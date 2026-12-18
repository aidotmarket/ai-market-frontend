import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { bytesToHex, hexToBytes } from '@noble/ciphers/utils.js';
import type { DataRequestDetail, ListingDetail } from '@/types';
import { isRequestId } from '../buyer-request-publication';
import { validateListingRedirect } from '../redirect';
import {
  applyAction, initialSnapshot, interruptOnRestore, isRevision, isSnapshot,
  type Action, type Snapshot,
} from './state';

const VERSION = 1;
const ANONYMOUS_LIFETIME_MS = 60 * 60 * 1000;
// Per-flow UTF-8 JSON budget, before base64 overhead. Never evict a turn to fit.
export const MAX_CHECKPOINT_BYTES = 2 * 1024 * 1024;
const MAX_ENVELOPE_LENGTH = Math.ceil((MAX_CHECKPOINT_BYTES + 16) / 3) * 4 + 256;

export type FlowScope = {
  visitId: string;
  generation: string;
  flowId: string;
  destination: string;
} & (
  | { kind: 'listing'; resourceId: ListingDetail['id'] }
  | { kind: 'respond'; resourceId: DataRequestDetail['id'] }
);

type Grant = {
  status: 'active';
  scope: FlowScope;
  credential: string;
  accountId: string | null;
  /** Server continuity generation for the current browser/account binding. */
  sessionGeneration: string;
  /** Original server admission time. Remains fixed through reload and handoff. */
  startedAt: number;
  /** Fixed server continuity cutoff, which may be shortened. Do not pass a sliding TTL. */
  expiresAt: number;
  minimumRevision: number;
};

type Authorization = Grant | { status: 'expired' | 'revoked' | 'unavailable' };
type TabStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export type CheckpointOptions = {
  storage: TabStorage;
  scope: FlowScope;
  /** Read the current server decision for this scope and credential. The adapter
   * must fence stale responses and report unavailable until revalidation completes.
   * A sign-in or same-account binding advance keeps the credential and startedAt.
   * To authorize only a live unsent draft after expiry, report the same binding
   * with its elapsed cutoff. A bare expired decision cannot authorize disclosure. */
  authorization: (scope: FlowScope, credential: string) => Authorization;
  now?: () => number;
  /** A clock whose authority is uncertain returns undefined without expiring the sealed copy. */
  authorizationTime?: () => number | undefined;
};

type Failure = 'missing' | 'exists' | 'denied' | 'expired' | 'revoked' | 'unavailable'
  | 'invalid-checkpoint' | 'storage-failed' | 'capacity' | 'conflict' | 'invalid-transition';

type ReadResult =
  | { status: 'active'; snapshot: Snapshot; automaticSend: 'disarmed' }
  | { status: 'expired'; unsentDraft?: Snapshot['draft']; cleanupPending: boolean }
  | { status: 'revoked'; cleanupPending: boolean }
  | { status: 'conflict' | 'unavailable' };

type Checkpoint = {
  deadline: () => number;
  read: () => ReadResult;
  accept: (action: Action) => { status: 'accepted'; snapshot: Snapshot } | { status: Failure };
  discard: () => ReadResult;
  /** Drop live state. Any sealed copy left behind is handled by the current owner or boot cleanup. */
  release: () => void;
};

type Envelope = { version: typeof VERSION; credential: string; nonce: string; ciphertext: string };

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const hexCredential = /^[a-f0-9]{64}(?![\s\S])/;
const nonceFormat = /^[a-f0-9]{48}(?![\s\S])/;
const LISTING_BIND_BYTES = JSON.stringify('00000000-0000-0000-0000-000000000000').length - 'null'.length;

function storageKey(scope: FlowScope) {
  return `ai-market:continuity:${scope.flowId}`;
}

// Observations exist only while synchronous validation is on the stack. A
// nested checkpoint mutation invalidates every outstanding observation of the slot.
const slotObservations = new Map<string, object>();

function observeSlot<T>(slot: string, verify: (changed: () => boolean) => T): T {
  const outer = slotObservations.get(slot);
  const observation = outer ?? {};
  if (!outer) slotObservations.set(slot, observation);
  const changed = () => slotObservations.get(slot) !== observation;
  try {
    return verify(changed);
  } finally {
    if (!outer && !changed()) slotObservations.delete(slot);
  }
}

function mutateSlot(slot: string, mutate: () => void) {
  slotObservations.delete(slot);
  try {
    mutate();
  } finally {
    slotObservations.delete(slot);
  }
}

function validScope(scope: FlowScope) {
  if (!scope.visitId || !scope.generation || !scope.flowId || !scope.resourceId) return false;
  if (scope.kind === 'listing') {
    return Boolean(scope.destination && validateListingRedirect(scope.destination) === scope.destination
      && !/[?#]/.test(scope.destination));
  }
  return scope.kind === 'respond' && scope.resourceId.length === 36 && isRequestId(scope.resourceId)
    && scope.destination === `/requests/${scope.resourceId}`;
}

function scopeParts(scope: FlowScope) {
  return [scope.visitId, scope.generation, scope.flowId, scope.kind, scope.resourceId, scope.destination];
}

export function scopeMatches(a: FlowScope, b: FlowScope) {
  const actual = scopeParts(a);
  return scopeParts(b).every((part, i) => part === actual[i]);
}

function validGrant(grant: Grant, scope: FlowScope, credential: string) {
  return scopeMatches(scope, grant.scope) && grant.credential === credential
    && Boolean(grant.sessionGeneration) && isRevision(grant.minimumRevision)
    && isRevision(grant.startedAt) && isRevision(grant.expiresAt);
}

function grantDeadline(grant: Grant) {
  return Math.min(grant.startedAt + ANONYMOUS_LIFETIME_MS, grant.expiresAt);
}

function associatedData(grant: Grant): Uint8Array {
  return encoder.encode(JSON.stringify([VERSION, ...scopeParts(grant.scope), grant.credential, grant.startedAt]));
}

function readEnvelope(raw: string): Envelope {
  if (raw.length > MAX_ENVELOPE_LENGTH) throw new Error('Invalid continuation envelope');
  const value = JSON.parse(raw) as Partial<Envelope> | null;
  if (value?.version !== VERSION || typeof value.credential !== 'string' || !hexCredential.test(value.credential)
    || typeof value.nonce !== 'string' || !nonceFormat.test(value.nonce)
    || typeof value.ciphertext !== 'string') throw new Error('Invalid continuation envelope');
  return value as Envelope;
}

function toBase64(bytes: Uint8Array) {
  const chunks = [];
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 8192)));
  }
  return btoa(chunks.join(''));
}

/** Only an opaque selector for the server key-release request. A read never modifies storage. */
export function readRestoreCredential(storage: TabStorage, scope: FlowScope):
  { status: 'found'; credential: string } | { status: 'missing' | 'storage-failed' | 'invalid-checkpoint' | 'denied' } {
  if (!validScope(scope)) return { status: 'denied' };
  let raw: string | null;
  try {
    raw = storage.getItem(storageKey(scope));
  } catch {
    return { status: 'storage-failed' };
  }
  if (raw === null) return { status: 'missing' };
  try {
    return { status: 'found', credential: readEnvelope(raw).credential };
  } catch {
    return { status: 'invalid-checkpoint' };
  }
}

function seal(snapshot: Snapshot, grant: Grant, key: Uint8Array):
  { status: 'sealed'; raw: string } | { status: 'capacity' | 'storage-failed' } {
  const bytes = encoder.encode(JSON.stringify(snapshot));
  try {
    let requiredBytes = bytes.length;
    if (snapshot.kind === 'listing') {
      // A pending turn may be interrupted before binding, or projected as
      // interrupted on restore and saved by the bind in the same revision.
      const needsBinding = snapshot.accountId === null;
      const pending = snapshot.turns.at(-1)?.result.kind === 'pending';
      const requiredRevision = snapshot.revision + Number(needsBinding) + Number(pending);
      if (!isRevision(requiredRevision)) return { status: 'capacity' };
      requiredBytes += String(requiredRevision).length - String(snapshot.revision).length;
      if (needsBinding) requiredBytes += LISTING_BIND_BYTES;
      if (pending) requiredBytes += 'interrupted'.length - 'pending'.length;
    }
    if (requiredBytes > MAX_CHECKPOINT_BYTES) return { status: 'capacity' };
    const nonce = crypto.getRandomValues(new Uint8Array(24));
    const ciphertext = xchacha20poly1305(key, nonce, associatedData(grant)).encrypt(bytes);
    return {
      status: 'sealed',
      raw: JSON.stringify({
        version: VERSION, credential: grant.credential, nonce: bytesToHex(nonce), ciphertext: toBase64(ciphertext),
      } satisfies Envelope),
    };
  } catch {
    return { status: 'storage-failed' };
  } finally {
    bytes.fill(0);
  }
}

type CleanupResult = { status: 'cleared' | 'denied' | 'storage-failed' | 'invalid-checkpoint' };

/** Remove a retired scope on boot without opening the sealed checkpoint. */
export function clearRetiredCheckpoint(options: CheckpointOptions, credential: string): CleanupResult {
  const { storage, scope, authorization, authorizationTime = options.now ?? Date.now } = options;
  if (!validScope(scope) || !hexCredential.test(credential)) return { status: 'denied' };
  try {
    const decision = authorization({ ...scope }, credential);
    if (decision.status !== 'expired' && decision.status !== 'revoked'
      && !(decision.status === 'active' && validGrant(decision, scope, credential)
        && (authorizationTime() ?? -Infinity) >= grantDeadline(decision))) return { status: 'denied' };
  } catch {
    return { status: 'denied' };
  }
  return removeByCredential(storage, scope, credential);
}

function removeByCredential(storage: TabStorage, scope: FlowScope, credential: string): CleanupResult {
  const candidate = readRestoreCredential(storage, scope);
  if (candidate.status === 'missing') return { status: 'cleared' };
  if (candidate.status !== 'found') return { status: candidate.status };
  if (candidate.credential !== credential) return { status: 'denied' };
  const slot = storageKey(scope);
  try {
    mutateSlot(slot, () => storage.removeItem(slot));
    return { status: 'cleared' };
  } catch {
    return { status: 'storage-failed' };
  }
}

/** The server must issue the per-flow key and a random 32-byte credential. This layer
 * consumes current server authorization and has no path that mints or renews it. */
export function openCheckpoint(
  options: CheckpointOptions,
  operation: 'start' | 'restore',
  credential: string,
  serverKey: Uint8Array,
): { status: 'ready'; checkpoint: Checkpoint } | { status: Failure } {
  const { storage, authorizationTime = options.now ?? Date.now, authorization } = options;
  const scope = { ...options.scope };
  if (!validScope(scope) || !hexCredential.test(credential) || serverKey.byteLength !== 32) {
    return { status: 'denied' };
  }

  function current(): Authorization {
    try {
      return authorization({ ...scope }, credential);
    } catch {
      return { status: 'unavailable' };
    }
  }

  const grant = current();
  if (grant.status !== 'active') return { status: grant.status };
  if (!validGrant(grant, scope, credential)) return { status: 'denied' };
  // Capture primitive bindings. The adapter may replace its current decision after open.
  const initialGrant = { ...grant, scope };
  let deadline = grantDeadline(grant);
  let minimumRevision = grant.minimumRevision;
  function deadlineStatus(time: number | undefined) {
    if (time === undefined) return 'unavailable' as const;
    if (time >= deadline) return 'expired' as const;
  }
  const openingStatus = deadlineStatus(authorizationTime());
  if (openingStatus) return { status: openingStatus };

  const slot = storageKey(scope);
  function checkOpening(revision: number): Failure | undefined {
    const time = authorizationTime();
    const decision = current();
    if (decision.status !== 'active') return decision.status;
    if (!validGrant(decision, scope, credential) || decision.startedAt !== initialGrant.startedAt
      || decision.accountId !== initialGrant.accountId
      || decision.sessionGeneration !== initialGrant.sessionGeneration) return 'conflict';
    deadline = Math.min(deadline, grantDeadline(decision));
    minimumRevision = Math.max(minimumRevision, decision.minimumRevision);
    const timing = deadlineStatus(time);
    if (timing) return timing;
    if (revision < minimumRevision) return 'conflict';
  }

  function verifyOpening(expected: string | null, revision: number): Failure | undefined {
    return observeSlot(slot, changed => {
      const before = checkOpening(revision);
      if (before) return before;
      let raw: string | null | undefined;
      try {
        raw = storage.getItem(slot);
      } catch {
        // A failed retrieval can also outlast the grant.
      }
      const after = checkOpening(revision);
      if (after) return after;
      if (raw === undefined) return 'storage-failed';
      if (raw !== expected || changed()) return expected === null ? 'exists' : 'conflict';
    });
  }

  let raw: string | null;
  try {
    raw = storage.getItem(slot);
  } catch {
    return { status: 'storage-failed' };
  }
  let state: Snapshot;
  if (operation === 'restore') {
    if (raw === null) return { status: 'missing' };
    try {
      const envelope = readEnvelope(raw);
      if (envelope.credential !== credential) return { status: 'denied' };
      const nonce = hexToBytes(envelope.nonce);
      const ciphertext = Uint8Array.from(atob(envelope.ciphertext), char => char.charCodeAt(0));
      if (ciphertext.length > MAX_CHECKPOINT_BYTES + 16) return { status: 'invalid-checkpoint' };
      const bytes = xchacha20poly1305(serverKey, nonce, associatedData(initialGrant)).decrypt(ciphertext);
      let decoded: unknown;
      try {
        decoded = JSON.parse(decoder.decode(bytes));
      } finally {
        bytes.fill(0);
      }
      if (!isSnapshot(decoded, scope.kind)) return { status: 'invalid-checkpoint' };
      if (decoded.kind === 'respond') {
        const accountId = decoded.accountId ?? decoded.submission?.accountId;
        if (accountId !== undefined && accountId !== initialGrant.accountId) return { status: 'denied' };
      } else if (decoded.accountId != null && decoded.accountId !== initialGrant.accountId) {
        return { status: 'denied' };
      }
      if (decoded.revision < minimumRevision) return { status: 'conflict' };
      state = interruptOnRestore(decoded);
      const status = verifyOpening(raw, state.revision);
      if (status) return { status };
    } catch {
      return { status: 'invalid-checkpoint' };
    }
  } else {
    if (raw !== null) return { status: 'exists' };
    if (minimumRevision > 0) return { status: 'conflict' };
    state = initialSnapshot(scope.kind);
    if (state.kind === 'listing') state = { ...state, accountId: initialGrant.accountId };
    if (state.kind === 'respond' && initialGrant.accountId !== null) {
      state = { ...state, accountId: initialGrant.accountId };
    }
    const sealed = seal(state, initialGrant, serverKey);
    if (sealed.status !== 'sealed') return { status: sealed.status };
    try {
      const status = verifyOpening(raw, state.revision);
      if (status) return { status };
      mutateSlot(slot, () => storage.setItem(slot, sealed.raw));
      raw = sealed.raw;
      const readback = verifyOpening(raw, state.revision);
      if (readback) return { status: readback };
    } catch {
      return { status: 'storage-failed' };
    }
  }

  let stored: string | null = raw;
  let snapshot: Snapshot | undefined = state;
  const key = new Uint8Array(serverKey);
  let revision = state.revision;
  let retirement: 'revoked' | 'expired' | 'conflict' | 'released' | 'discarded' | undefined;
  let discardRequested = false;
  let revocationNeedsLookup = false;
  let unsentDraft: Snapshot['draft'] | undefined;

  function dropSnapshot() {
    snapshot = undefined;
    key.fill(0);
  }

  function retire(reason: NonNullable<typeof retirement>) {
    if (reason !== 'expired') unsentDraft = undefined;
    if (reason === 'conflict' || reason === 'released') stored = null;
    retirement = reason;
    dropSnapshot();
  }

  function retrieveForCleanup(): string | null | undefined {
    try {
      return storage.getItem(slot);
    } catch {
      return undefined;
    }
  }

  function removeOwnedCopy(raw: string | null | undefined): boolean {
    if (raw === undefined) {
      unsentDraft = undefined;
      return stored !== null;
    }
    if (stored !== null && raw === stored) {
      try {
        mutateSlot(slot, () => storage.removeItem(slot));
      } catch {
        return true;
      }
    } else if (raw !== null) {
      unsentDraft = undefined;
    }
    stored = null;
    return false;
  }

  function discardOwnedCopy(): boolean {
    return stored !== null && removeOwnedCopy(retrieveForCleanup());
  }

  function cleanupRevokedCopy(): boolean {
    if (revocationNeedsLookup) {
      // Authoritative revocation covers the current revision of the credential.
      // Pin the observed copy so a failed removal cannot target a replacement.
      let raw: string | null;
      try {
        raw = storage.getItem(slot);
      } catch {
        return true;
      }
      try {
        stored = raw !== null && readEnvelope(raw).credential === credential ? raw : null;
      } catch {
        stored = null;
      }
      revocationNeedsLookup = false;
    }
    return discardOwnedCopy();
  }

  function expire(authorized: boolean): Exclude<ReadResult, { status: 'active' }> {
    if (stored === null && unsentDraft === undefined) {
      retire('expired');
      return { status: discardRequested ? 'revoked' : 'expired', cleanupPending: false };
    }

    return observeSlot(slot, changed => {
      const expected = stored;
      const raw = retrieveForCleanup();
      const retiredDuringRetrieval = retiredResult();
      if (retiredDuringRetrieval) return retiredDuringRetrieval;
      const decision = current();
      const retiredDuringAuthorization = retiredResult();
      if (retiredDuringAuthorization) return retiredDuringAuthorization;
      const refreshed = checkAuthorization(decision);
      if (refreshed === 'revoked') return { status: 'revoked', cleanupPending: cleanupRevokedCopy() };

      // Supersession clears ownership in checkAuthorization. A reentrant
      // mutation also invalidates the bytes returned by this retrieval.
      const owned = changed() || stored !== expected ? undefined : raw;
      if (!discardRequested && stored !== null && owned === stored && snapshot) unsentDraft = snapshot.draft;
      retire('expired');
      if (discardRequested && !refreshed && decision.status !== 'expired') {
        return { status: 'revoked', cleanupPending: stored !== null };
      }
      const cleanupPending = removeOwnedCopy(owned);
      const retiredDuringRemoval = retiredResult();
      if (retiredDuringRemoval) return retiredDuringRemoval;
      if (discardRequested) return { status: 'revoked', cleanupPending };
      return authorized && refreshed && unsentDraft !== undefined
        ? { status: 'expired', unsentDraft: { ...unsentDraft }, cleanupPending }
        : { status: 'expired', cleanupPending };
    });
  }

  function retiredResult(): Exclude<ReadResult, { status: 'active' }> | undefined {
    if (retirement === 'revoked') return { status: 'revoked', cleanupPending: cleanupRevokedCopy() };
    if (retirement === 'released') return { status: 'unavailable' };
    if (discardRequested && stored === null && (retirement === 'discarded' || retirement === 'expired')) {
      return { status: 'revoked', cleanupPending: false };
    }
  }

  function checkAuthorization(decision: Authorization): boolean | 'revoked' {
    const matching = decision.status === 'active' && scopeMatches(scope, decision.scope)
      && decision.credential === credential && decision.startedAt === initialGrant.startedAt;
    if (decision.status === 'revoked' || (matching
      && initialGrant.accountId !== null && decision.accountId !== initialGrant.accountId)) {
      revocationNeedsLookup = true;
      retire('revoked');
      return 'revoked';
    }
    if (decision.status !== 'active') return false;
    if (!matching) {
      retire('conflict');
      return false;
    }
    if (!validGrant(decision, scope, credential)) return false;
    deadline = Math.min(deadline, grantDeadline(decision));
    minimumRevision = Math.max(minimumRevision, decision.minimumRevision);
    if (decision.accountId !== initialGrant.accountId
      || decision.sessionGeneration !== initialGrant.sessionGeneration
      || revision < minimumRevision) {
      retire('conflict');
      return false;
    }
    return true;
  }

  function check(): Exclude<ReadResult, { status: 'active' }> | { status: 'active' } {
    const retired = retiredResult();
    if (retired) return retired;
    // The clock may synchronously withdraw authority. Read the decision after sampling it.
    const time = authorizationTime();
    const retiredDuringClock = retiredResult();
    if (retiredDuringClock) return retiredDuringClock;
    const decision = current();
    const retiredDuringAuthorization = retiredResult();
    if (retiredDuringAuthorization) return retiredDuringAuthorization;
    const authorized = checkAuthorization(decision);
    if (authorized === 'revoked') return { status: 'revoked', cleanupPending: cleanupRevokedCopy() };
    if (discardRequested && !authorized && decision.status !== 'expired'
      && (retirement === 'discarded' || retirement === 'expired')) {
      // A retry can wait for binding confirmation when revalidation is unresolved.
      return { status: 'revoked', cleanupPending: true };
    }
    const timing = deadlineStatus(time);
    if (decision.status === 'expired' || timing === 'expired' || retirement === 'expired') {
      return expire(authorized);
    }
    if (retirement === 'conflict') return { status: 'conflict' };
    if (!authorized || timing === 'unavailable') return { status: 'unavailable' };
    if (discardRequested) {
      retire('discarded');
      return { status: 'revoked', cleanupPending: discardOwnedCopy() };
    }
    return { status: 'active' };
  }

  function ownershipLoss(expected: string): 'unavailable' | 'conflict' | undefined {
    if (retirement === 'released') return 'unavailable';
    if (stored !== expected || !snapshot) return 'conflict';
  }

  function verifyCopy(expected: string): ReturnType<typeof check> | { status: 'storage-failed' } {
    return observeSlot(slot, changed => {
      const first = retrieveCopy(expected);
      if (first.status !== 'active') return first;
      // Confirm bytes after the first callbacks, then refresh authority after
      // that retrieval. Observed writes and handle state fence the last callbacks.
      const final = retrieveCopy(expected);
      if (final.status === 'active' && changed()) return { status: 'conflict' };
      return final;
    });
  }

  function retrieveCopy(expected: string): ReturnType<typeof check> | { status: 'storage-failed' } {
    let raw: string | null | undefined;
    try {
      raw = storage.getItem(slot);
    } catch {
      // Recheck authority even if retrieval fails so retirement can still run.
    }
    const result = check();
    if (result.status !== 'active') return result;
    const loss = ownershipLoss(expected);
    if (loss) return { status: loss };
    if (raw === undefined) return { status: 'storage-failed' };
    if (raw !== expected) {
      retire('conflict');
      return { status: 'conflict' };
    }
    return result;
  }

  function read(): ReadResult {
    const result = check();
    if (result.status !== 'active') return result;
    const live = snapshot;
    const expected = stored;
    if (!live || expected === null) return { status: 'conflict' };
    const retrieved = verifyCopy(expected);
    if (retrieved.status === 'storage-failed') return { status: 'unavailable' };
    if (retrieved.status !== 'active') return retrieved;
    const published = structuredClone(live);
    const final = verifyCopy(expected);
    if (final.status === 'storage-failed') return { status: 'unavailable' };
    if (final.status !== 'active') return final;
    return { status: 'active', snapshot: published, automaticSend: 'disarmed' };
  }

  function accept(action: Action): ReturnType<Checkpoint['accept']> {
    const live = snapshot;
    let expected = stored;
    const { status } = check();
    if (status !== 'active') return { status };
    if (!live || expected === null) return { status: 'conflict' };
    const loss = ownershipLoss(expected);
    if (loss) return { status: loss };
    if (((action.type === 'bind-response' || action.type === 'bind-listing') && action.accountId !== initialGrant.accountId)
      || (action.type === 'dispatch-response' && action.submission.accountId !== initialGrant.accountId)) {
      return { status: 'invalid-transition' };
    }
    const next = applyAction(live, action);
    if (!next || !isSnapshot(next, scope.kind)) return { status: 'invalid-transition' };
    const sealed = next === live ? undefined : seal(next, initialGrant, key);
    const beforeWrite = verifyCopy(expected);
    if (beforeWrite.status !== 'active') return { status: beforeWrite.status };
    if (sealed) {
      if (sealed.status !== 'sealed') return { status: sealed.status };
      // The final comparison and replacement use synchronous tab storage.
      try {
        mutateSlot(slot, () => storage.setItem(slot, sealed.raw));
      } catch {
        return { status: 'storage-failed' };
      }
      const lossAfterWrite = ownershipLoss(expected);
      if (lossAfterWrite) return { status: lossAfterWrite };
      expected = stored = sealed.raw;
      snapshot = next;
      revision = next.revision;
    }
    const published = structuredClone(next);
    const final = verifyCopy(expected);
    if (final.status !== 'active') return { status: final.status };
    return { status: 'accepted', snapshot: published };
  }

  return {
    status: 'ready',
    checkpoint: {
      deadline: () => deadline,
      read,
      accept,
      release: () => retire('released'),
      discard: () => {
        discardRequested = true;
        unsentDraft = undefined;
        dropSnapshot();
        const result = check();
        return result.status === 'active' ? { status: 'conflict' } : result;
      },
    },
  };
}
