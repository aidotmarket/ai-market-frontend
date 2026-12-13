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

type Options = {
  storage: TabStorage;
  scope: FlowScope;
  /** Read the current server decision for this scope and credential. The adapter
   * must fence stale responses and report unavailable until revalidation completes.
   * A sign-in or same-account binding advance keeps the credential and startedAt. */
  authorization: (scope: FlowScope, credential: string) => Authorization;
  now?: () => number;
};

type Failure = 'missing' | 'exists' | 'denied' | 'expired' | 'revoked' | 'unavailable'
  | 'invalid-checkpoint' | 'storage-failed' | 'capacity' | 'conflict' | 'invalid-transition';

type ReadResult =
  | { status: 'active'; snapshot: Snapshot; automaticSend: 'disarmed' }
  | { status: 'expired'; unsentDraft?: Snapshot['draft']; cleanupPending: boolean }
  | { status: 'revoked'; cleanupPending: boolean }
  | { status: 'conflict' | 'unavailable' };

type Checkpoint = {
  read: () => ReadResult;
  accept: (action: Action) => { status: 'accepted'; snapshot: Snapshot } | { status: Failure };
  discard: () => ReadResult;
  release: () => void;
};

type Envelope = { version: typeof VERSION; credential: string; nonce: string; ciphertext: string };

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const hexCredential = /^[a-f0-9]{64}(?![\s\S])/;
const nonceFormat = /^[a-f0-9]{48}(?![\s\S])/;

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

function scopeMatches(a: FlowScope, b: FlowScope) {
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
  if (bytes.length > MAX_CHECKPOINT_BYTES) return { status: 'capacity' };
  try {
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
export function clearRetiredCheckpoint(options: Options, credential: string): CleanupResult {
  const { storage, scope, authorization, now = Date.now } = options;
  if (!validScope(scope) || !hexCredential.test(credential)) return { status: 'denied' };
  try {
    const decision = authorization({ ...scope }, credential);
    if (decision.status !== 'expired' && decision.status !== 'revoked'
      && !(decision.status === 'active' && validGrant(decision, scope, credential)
        && now() >= grantDeadline(decision))) return { status: 'denied' };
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
  options: Options,
  operation: 'start' | 'restore',
  credential: string,
  serverKey: Uint8Array,
): { status: 'ready'; checkpoint: Checkpoint } | { status: Failure } {
  const { storage, now = Date.now, authorization } = options;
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
  if (now() >= deadline) return { status: 'expired' };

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
      if (decoded.revision < grant.minimumRevision) return { status: 'conflict' };
      if (now() >= deadline) return { status: 'expired' };
      state = interruptOnRestore(decoded);
    } catch {
      return { status: 'invalid-checkpoint' };
    }
  } else {
    if (raw !== null) return { status: 'exists' };
    if (grant.minimumRevision > 0) return { status: 'conflict' };
    state = initialSnapshot(scope.kind);
    const sealed = seal(state, initialGrant, serverKey);
    if (sealed.status !== 'sealed') return { status: sealed.status };
    try {
      if (now() >= deadline) return { status: 'expired' };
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
  let retainedRevision: number | undefined;
  let retirement: 'revoked' | 'expired' | 'conflict' | 'released' | undefined;
  let unsentDraft: Snapshot['draft'] | undefined;

  function retire(reason: NonNullable<typeof retirement>) {
    if (reason !== 'expired') {
      unsentDraft = undefined;
      retainedRevision = undefined;
    }
    retirement = reason;
    snapshot = undefined;
    key.fill(0);
  }

  function discardOwnedCopy(): boolean {
    if (stored === null) return false;
    try {
      if (storage.getItem(slot) === stored) storage.removeItem(slot);
      stored = null;
      return false;
    } catch {
      return true;
    }
  }

  function cleanupRetiredCopy() {
    stored = null;
    return removeByCredential(storage, scope, credential).status === 'storage-failed';
  }

  function expire() {
    if (snapshot && snapshot.revision >= minimumRevision) {
      try {
        if (storage.getItem(slot) === stored) {
          unsentDraft = snapshot.draft;
          retainedRevision = snapshot.revision;
        }
      } catch {
        // Without the current slot, the live snapshot cannot be confirmed.
      }
    }
    if (retainedRevision !== undefined && retainedRevision < minimumRevision) {
      unsentDraft = undefined;
      retainedRevision = undefined;
    }
    retire('expired');
  }

  let authoritativeRevocation = false;

  function check(): Exclude<ReadResult, { status: 'active' }> | { status: 'active' } {
    if (retirement === 'revoked') {
      return { status: 'revoked', cleanupPending: authoritativeRevocation ? cleanupRetiredCopy() : discardOwnedCopy() };
    }
    if (retirement === 'released') return { status: 'unavailable' };
    const decision = current();
    const matching = decision.status === 'active' && scopeMatches(scope, decision.scope)
      && decision.credential === credential && decision.startedAt === initialGrant.startedAt;
    if (decision.status === 'revoked' || (decision.status === 'active' && matching
      && initialGrant.accountId !== null && decision.accountId !== initialGrant.accountId)) {
      authoritativeRevocation = true;
      retire('revoked');
      return { status: 'revoked', cleanupPending: cleanupRetiredCopy() };
    }
    if (decision.status === 'active' && !matching) retire('conflict');
    const authorized = decision.status === 'active' && matching && validGrant(decision, scope, credential);
    if (authorized) {
      deadline = Math.min(deadline, grantDeadline(decision));
      minimumRevision = Math.max(minimumRevision, decision.minimumRevision);
      if (decision.accountId !== initialGrant.accountId
        || decision.sessionGeneration !== initialGrant.sessionGeneration) retire('conflict');
    }
    if (decision.status === 'expired' || now() >= deadline || retirement === 'expired') {
      expire();
      const cleanupPending = cleanupRetiredCopy();
      return authorized && unsentDraft !== undefined
        ? { status: 'expired', unsentDraft: structuredClone(unsentDraft), cleanupPending }
        : { status: 'expired', cleanupPending };
    }
    if (retirement === 'conflict') return { status: 'conflict' };
    if (!authorized) return { status: 'unavailable' };
    if (snapshot && snapshot.revision < minimumRevision) {
      retire('conflict');
      return { status: 'conflict' };
    }
    return { status: 'active' };
  }

  function read(): ReadResult {
    const result = check();
    if (result.status !== 'active') return result;
    if (!snapshot) return { status: 'conflict' };
    try {
      if (storage.getItem(slot) !== stored) {
        retire('conflict');
        return { status: 'conflict' };
      }
    } catch {
      return { status: 'unavailable' };
    }
    return { status: 'active', snapshot: structuredClone(snapshot), automaticSend: 'disarmed' };
  }

  function accept(action: Action): ReturnType<Checkpoint['accept']> {
    const { status } = check();
    if (status !== 'active' || !snapshot) {
      return { status: status === 'active' ? 'conflict' : status };
    }
    const next = applyAction(snapshot, action);
    if (!next || !isSnapshot(next, scope.kind)) return { status: 'invalid-transition' };
    try {
      if (storage.getItem(slot) !== stored) {
        retire('conflict');
        return { status: 'conflict' };
      }
      const sealed = next === snapshot ? undefined : seal(next, initialGrant, key);
      if (now() >= deadline) {
        expire();
        cleanupRetiredCopy();
        return { status: 'expired' };
      }
      if (sealed) {
        if (sealed.status !== 'sealed') return { status: sealed.status };
        // One synchronous replacement. Publish the new revision only after it succeeds.
        storage.setItem(slot, sealed.raw);
        stored = sealed.raw;
        snapshot = next;
      }
    } catch {
      return { status: 'storage-failed' };
    }
    return { status: 'accepted', snapshot: structuredClone(snapshot) };
  }

  return {
    status: 'ready',
    checkpoint: {
      read,
      accept,
      release: () => {
        retire('released');
        stored = null;
      },
      discard: () => {
        const result = check();
        if (result.status === 'revoked' || result.status === 'conflict') return result;
        if (result.status === 'unavailable') {
          retire('conflict');
          return result;
        }
        retire('revoked');
        return { status: 'revoked', cleanupPending: discardOwnedCopy() };
      },
    },
  };
}
