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
  /** Side-effect-free witness for expiry's final authorization and slot lookup.
   * Without it, authorization must return the current decision and getItem must
   * observe the current slot without changing either. Otherwise supply a token
   * and replace it with a fresh symbol synchronously on every change to effective
   * authorization or the slot, even if the previous state is restored. */
  expiryInvalidationToken?: () => symbol;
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
  try {
    storage.removeItem(storageKey(scope));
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
  const { storage, authorizationTime = options.now ?? Date.now, authorization, expiryInvalidationToken } = options;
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
  function deadlineStatus() {
    const time = authorizationTime();
    if (time === undefined) return 'unavailable' as const;
    if (time >= deadline) return 'expired' as const;
  }
  const openingStatus = deadlineStatus();
  if (openingStatus) return { status: openingStatus };

  const slot = storageKey(scope);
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
      if (decoded.revision < grant.minimumRevision) return { status: 'conflict' };
      const status = deadlineStatus();
      if (status) return { status };
      state = interruptOnRestore(decoded);
    } catch {
      return { status: 'invalid-checkpoint' };
    }
  } else {
    if (raw !== null) return { status: 'exists' };
    if (grant.minimumRevision > 0) return { status: 'conflict' };
    state = initialSnapshot(scope.kind);
    if (state.kind === 'listing') state = { ...state, accountId: initialGrant.accountId };
    if (state.kind === 'respond' && initialGrant.accountId !== null) {
      state = { ...state, accountId: initialGrant.accountId };
    }
    const sealed = seal(state, initialGrant, serverKey);
    if (sealed.status !== 'sealed') return { status: sealed.status };
    try {
      const status = deadlineStatus();
      if (status) return { status };
      storage.setItem(slot, sealed.raw);
      raw = sealed.raw;
    } catch {
      return { status: 'storage-failed' };
    }
  }

  let stored: string | null = raw;
  let snapshot: Snapshot | undefined = state;
  const key = new Uint8Array(serverKey);
  let minimumRevision = grant.minimumRevision;
  let revision = state.revision;
  let retirement: 'revoked' | 'expired' | 'conflict' | 'released' | 'discarded' | undefined;
  let discardRequested = false;
  let revocationNeedsLookup = false;
  let expiryDraft: { draft: Snapshot['draft']; verified: boolean } | undefined;
  let checkingAuthority = false;
  let cleaningRevocation = false;
  let expiryDepth = 0;
  let settlingExpiry = false;

  function dropSnapshot() {
    snapshot = undefined;
    key.fill(0);
  }

  function retire(reason: NonNullable<typeof retirement>) {
    if (reason !== 'expired') expiryDraft = undefined;
    if (reason === 'conflict' || reason === 'released') stored = null;
    retirement = reason;
    dropSnapshot();
  }

  function discardOwnedCopy(): boolean {
    const expected = stored;
    if (expected === null) return false;
    let raw: string | null;
    try {
      raw = storage.getItem(slot);
    } catch {
      return stored !== null;
    }
    if (stored !== expected) return stored !== null;
    if (raw === expected) {
      try {
        storage.removeItem(slot);
      } catch {
        return true;
      }
    }
    stored = null;
    return false;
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
      if (isReleased()) return false;
      try {
        stored = raw !== null && readEnvelope(raw).credential === credential ? raw : null;
      } catch {
        stored = null;
      }
      revocationNeedsLookup = false;
    }
    return discardOwnedCopy();
  }

  function terminalResult(): Exclude<ReadResult, { status: 'active' }> | undefined {
    if (retirement === 'released') return { status: 'unavailable' };
    if (retirement === 'revoked') {
      if (cleaningRevocation) return { status: 'revoked', cleanupPending: true };
      cleaningRevocation = true;
      try {
        const cleanupPending = cleanupRevokedCopy();
        return isReleased() ? { status: 'unavailable' } : { status: 'revoked', cleanupPending };
      } finally {
        cleaningRevocation = false;
      }
    }
  }

  function isReleased() {
    return retirement === 'released';
  }

  function refreshAuthorization() {
    checkingAuthority = true;
    const decision = current();
    checkingAuthority = false;
    if (isReleased()) return { authorized: false, bareExpiry: false };
    const matching = decision.status === 'active' && scopeMatches(scope, decision.scope)
      && decision.credential === credential && decision.startedAt === initialGrant.startedAt;
    if (decision.status === 'revoked' || (decision.status === 'active' && matching
      && initialGrant.accountId !== null && decision.accountId !== initialGrant.accountId)) {
      revocationNeedsLookup = true;
      retire('revoked');
      return { authorized: false, bareExpiry: false };
    }
    if (decision.status === 'active' && !matching) retire('conflict');
    const authorized = decision.status === 'active' && matching && validGrant(decision, scope, credential);
    if (authorized) {
      deadline = Math.min(deadline, grantDeadline(decision));
      minimumRevision = Math.max(minimumRevision, decision.minimumRevision);
      if (decision.accountId !== initialGrant.accountId
        || decision.sessionGeneration !== initialGrant.sessionGeneration
        || revision < minimumRevision) retire('conflict');
    }
    return { authorized, bareExpiry: decision.status === 'expired' };
  }

  function expiryResult(authorized: boolean) {
    const cleanupPending = stored !== null;
    if (discardRequested) return { status: 'revoked' as const, cleanupPending };
    return authorized && expiryDraft?.verified
      ? { status: 'expired' as const, unsentDraft: { ...expiryDraft.draft }, cleanupPending }
      : { status: 'expired' as const, cleanupPending };
  }

  function readSettledExpiryCopy() {
    settlingExpiry = true;
    try {
      return storage.getItem(slot);
    } catch {
      return undefined;
    } finally {
      settlingExpiry = false;
    }
  }

  function reconcileExpiryCopy(raw: string | null | undefined) {
    if (raw === stored) return true;
    // An empty slot can be the result of a removal whose acknowledgement failed.
    if (raw !== null || !expiryDraft?.verified) expiryDraft = undefined;
    if (raw !== undefined) stored = null;
    return false;
  }

  function readExpiryToken() {
    try {
      return expiryInvalidationToken ? expiryInvalidationToken() : null;
    } catch {
      return undefined;
    }
  }

  function verifyExpiryObservation(token: ReturnType<typeof readExpiryToken>) {
    const raw = readSettledExpiryCopy();
    if (isReleased() || raw === undefined) return undefined;
    if (token !== undefined && token === readExpiryToken()) return raw;
    // An observed successor is enough to give up ownership. Otherwise leave
    // the removal obligation and any verified draft for a later stable check.
    if (raw !== null) reconcileExpiryCopy(raw);
    return undefined;
  }

  function expire(authorized: boolean): Exclude<ReadResult, { status: 'active' }> {
    const terminal = terminalResult();
    if (terminal) return terminal;
    if (expiryDepth === 2 || settlingExpiry) return expiryResult(false);
    if (snapshot && !discardRequested) expiryDraft = { draft: snapshot.draft, verified: false };
    retire('expired');
    if (stored === null && expiryDraft === undefined) return expiryResult(false);

    expiryDepth++;
    try {
      const expected = stored;
      let observed: string | null | undefined;
      try {
        observed = storage.getItem(slot);
      } catch {
        // Recheck authority even when storage is inaccessible.
      }
      const afterObservation = terminalResult();
      if (afterObservation) return afterObservation;
      // The first lookup can return bytes captured before a nested expiry finished.
      const confirmed = observed === undefined ? undefined : readSettledExpiryCopy();
      const afterConfirmation = terminalResult();
      if (afterConfirmation) return afterConfirmation;
      const beforeAuthorization = readExpiryToken();
      const fresh = refreshAuthorization();
      const afterAuthorization = terminalResult();
      if (afterAuthorization) return afterAuthorization;
      if (observed !== null && observed !== expected && observed !== undefined) {
        expiryDraft = undefined;
        stored = null;
        return expiryResult(false);
      }
      reconcileExpiryCopy(confirmed);
      if (stored === null && expiryDraft === undefined) return expiryResult(false);
      // A withdrawal during lookup leaves any outstanding removal for a later check.
      if (stored !== null && authorized && !fresh.authorized && !fresh.bareExpiry) return expiryResult(false);
      if (confirmed === undefined) return expiryResult(false);

      // Authorization can replace the slot. Keep this check adjacent to removal.
      const verified = verifyExpiryObservation(beforeAuthorization);
      if (isReleased()) return { status: 'unavailable' };
      if (verified === undefined) return expiryResult(false);
      const canRecover = authorized && fresh.authorized;
      if (!reconcileExpiryCopy(verified) || stored === null) return expiryResult(canRecover);

      if (expiryDraft) expiryDraft.verified = true;
      settlingExpiry = true;
      try {
        storage.removeItem(slot);
        stored = null;
      } catch {
        // A retry can only remove the same sealed copy.
      } finally {
        settlingExpiry = false;
      }
      if (isReleased()) return { status: 'unavailable' };
      if (!canRecover || !expiryDraft) return expiryResult(false);
      const afterRemovalToken = readExpiryToken();
      const afterRemoval = refreshAuthorization();
      const afterRemovalAuthorization = terminalResult();
      if (afterRemovalAuthorization) return afterRemovalAuthorization;
      if (!afterRemoval.authorized || !expiryDraft) return expiryResult(false);

      // The final authorization can also install a successor. An empty slot
      // still permits recovery, even when removal reported failure.
      const remaining = verifyExpiryObservation(afterRemovalToken);
      if (isReleased()) return { status: 'unavailable' };
      if (remaining === undefined) return expiryResult(false);
      if (remaining !== null) reconcileExpiryCopy(remaining);
      return expiryResult(true);
    } finally {
      expiryDepth--;
    }
  }

  function check(): Exclude<ReadResult, { status: 'active' }> | { status: 'active' } {
    const terminal = terminalResult();
    if (terminal) return terminal;
    if (checkingAuthority) return { status: 'unavailable' };
    if (expiryDepth === 2 || settlingExpiry) return expiryResult(false);
    if (discardRequested && stored === null && (retirement === 'discarded' || retirement === 'expired')) {
      return { status: 'revoked', cleanupPending: false };
    }
    const { authorized, bareExpiry } = refreshAuthorization();
    const afterAuthorization = terminalResult();
    if (afterAuthorization) return afterAuthorization;
    if (discardRequested && !authorized && !bareExpiry
      && (retirement === 'discarded' || retirement === 'expired')) {
      // A retry can wait for binding confirmation when revalidation is unresolved.
      return { status: 'revoked', cleanupPending: true };
    }
    if (bareExpiry || retirement === 'expired') return expire(authorized);
    checkingAuthority = true;
    let timing: ReturnType<typeof deadlineStatus>;
    try {
      timing = deadlineStatus();
    } finally {
      checkingAuthority = false;
    }
    const afterTiming = terminalResult();
    if (afterTiming) return afterTiming;
    if (timing === 'expired') return expire(authorized);
    if (retirement === 'conflict') return { status: 'conflict' };
    if (!authorized || timing === 'unavailable') return { status: 'unavailable' };
    if (discardRequested) {
      retire('discarded');
      return { status: 'revoked', cleanupPending: discardOwnedCopy() };
    }
    return { status: 'active' };
  }

  function verifyReadCopy(expected: string): ReturnType<typeof check> {
    let raw: string | null | undefined;
    try {
      raw = storage.getItem(slot);
    } catch {
      // Recheck authority even if retrieval fails so retirement can still run.
    }
    const result = check();
    if (result.status !== 'active') return result;
    if (retirement === 'released') return { status: 'unavailable' };
    if (raw === undefined) return { status: 'unavailable' };
    if (stored !== expected) return { status: 'conflict' };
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
    const retrieved = verifyReadCopy(expected);
    if (retrieved.status !== 'active') return retrieved;
    const published = structuredClone(live);
    const final = verifyReadCopy(expected);
    if (final.status !== 'active') return final;
    return { status: 'active', snapshot: published, automaticSend: 'disarmed' };
  }

  function accept(action: Action): ReturnType<Checkpoint['accept']> {
    const { status } = check();
    if (status !== 'active' || !snapshot) {
      return { status: status === 'active' ? 'conflict' : status };
    }
    if (((action.type === 'bind-response' || action.type === 'bind-listing') && action.accountId !== initialGrant.accountId)
      || (action.type === 'dispatch-response' && action.submission.accountId !== initialGrant.accountId)) {
      return { status: 'invalid-transition' };
    }
    const next = applyAction(snapshot, action);
    if (!next || !isSnapshot(next, scope.kind)) return { status: 'invalid-transition' };
    try {
      if (storage.getItem(slot) !== stored) {
        retire('conflict');
        return { status: 'conflict' };
      }
      const sealed = next === snapshot ? undefined : seal(next, initialGrant, key);
      const timing = deadlineStatus();
      if (timing) {
        if (timing === 'expired') expire(true);
        return { status: timing };
      }
      if (sealed) {
        if (sealed.status !== 'sealed') return { status: sealed.status };
        // One synchronous replacement. Publish the new revision only after it succeeds.
        storage.setItem(slot, sealed.raw);
        stored = sealed.raw;
        snapshot = next;
        revision = next.revision;
      }
    } catch {
      return { status: 'storage-failed' };
    }
    const published = structuredClone(snapshot);
    const timing = deadlineStatus();
    if (timing) {
      if (timing === 'expired') expire(true);
      return { status: timing };
    }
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
        expiryDraft = undefined;
        dropSnapshot();
        const result = check();
        return result.status === 'active' ? { status: 'conflict' } : result;
      },
    },
  };
}
