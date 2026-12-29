'use client';

import { sha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { currentSessionRefresh } from '@/api/client';
import type { ListingReturnAdapter } from '@/components/ListingReturnBoundary';
import {
  accessTokenSessionClaims,
  authSessionOwner,
  authSessionOwnerSignalAvailable,
  installAuthSessionOwnerSignals,
  subscribeAuthSessionOwner,
} from '@/lib/auth-session-owner';
import { validateListingRedirect } from '@/lib/redirect';
import { authSessionIdentity, useAuthStore } from '@/store/auth';
import { openCheckpoint, readRestoreCredential, scopeMatches } from './checkpoint';
import type { ListingAdmission, ListingConflictTextValue, ListingReturnIntent, ListingScope } from './listing';
import { settledAnonymousListingOwner, type ListingAdmissionProvider, type ListingAnonymousCheckpointWriter } from './listing-admission';
import { LISTING_TAB_FENCE, readListingDiscovery } from './listing-admission-discovery';
import { canonicalUUID, httpsOrigin, validListingReturnOperation } from './listing-admission-http';
import { createMarketplaceListingDocumentOwner, type ListingDocumentDecision } from './listing-document-owner';
import {
  DEFAULT_LISTING_CLOCK_BOUNDS,
  exactListingAuthRedirect,
  isListingContinuityEnabled,
  isListingFlowRevoked,
  isListingPasswordReturnEnabled,
  LISTING_WRITER_JOURNAL,
  readListingContinuityDeployment,
  revokeListingTabContinuity,
  type ListingContinuityDeployment,
} from './listing-password-auth';
import {
  abandonListingCheckpointDelivery,
  abandonListingVisitBootstrap,
  advanceListingBoundCheckpoint,
  deliverListingCheckpointDocument,
  deliverListingCheckpointEdit,
  deliverListingCheckpointNavigation,
  requestListingPasswordHandoff,
  requestListingPasswordRestore,
  resolveListingReturnNavigation,
  revokeListingFlow,
  streamBoundListingQuestion,
  type ListingBoundGrant,
  type ListingCheckpointEditResult,
  type ListingFlowSelector,
  type ListingPasswordMethod,
  type ListingPasswordSelection,
  type ListingWriterProjection,
} from './listing-password-http';
import { LISTING_RETURN_JOURNAL, loadListingReturnJournal } from './listing-return-journal';
import { createListingServerClock } from './listing-server-clock';

export type MarketplaceListingContinuity = Readonly<{
  admissionProvider: ListingAdmissionProvider;
  returnAdapter: ListingReturnAdapter;
  revoke: () => void;
  dispose: () => void;
}>;

export type MarketplaceListingContinuityOptions = Readonly<{
  deployment?: ListingContinuityDeployment;
  originDocument?: Document;
}>;

type Completion = Extract<Awaited<ReturnType<ListingReturnAdapter['reconcile']>>, { status: 'completed' }>;

type ActiveBoundSession = {
  selection: ListingPasswordSelection;
  attemptId: string;
  accountId: string;
  authOwner: number;
  credential: string;
  scope: ListingScope;
  grant: ListingBoundGrant;
  key: Uint8Array;
  admission: ListingAdmission;
  fenceRaw: string;
  journalRaw: string;
  lastRevision: number;
  abortController: AbortController;
};

type PendingDocumentRecord = Readonly<{
  compareEpoch: number;
  activationId: string | null;
}>;

type PendingEditRecord = Readonly<{
  bound: boolean;
  attemptId?: string;
  eventId: string;
  activationId: string;
  epoch: number;
  previousEventId: string | null;
  previousRevision: number;
  nextRevision: number;
  previousAttemptId?: string | null;
  previousCanceled?: boolean;
  /** Identity of the local seal this event carries; its event ID under any epoch is derived from it. */
  sealId?: string;
}>;

/** A local seal that has not been accepted yet, with its identity (copied with storage into a native clone). */
type SealRecord = Readonly<{ revision: number; sealId: string }>;

/** Persisted fenced-writer conflict: the server's accepted edit belongs to another tab. No automatic writes follow. */
type ConflictRecord = Readonly<{ acceptedRevision: number; acceptedEventId: string | null }>;

type WriterRecord = Readonly<{
  version: 1;
  flowId: string;
  epoch: number;
  activationId: string | null;
  acceptedEventId: string | null;
  acceptedRevision: number;
  pendingDocument?: PendingDocumentRecord;
  pendingEdit?: PendingEditRecord;
  pendingBoundRevision?: number;
  unsentSeal?: SealRecord;
  /**
   * This tab's earlier local seals that are not settled yet, oldest first, below `unsentSeal` (identity only, never
   * text). A copy of this storage can deliver any of them, so each must stay recognisable when the server names it.
   */
  priorSeals?: readonly SealRecord[];
  /** Highest revision whose seal identity was dropped at the bound; such a revision can no longer be recognised. */
  sealFloor?: number;
  conflict?: ConflictRecord;
}>;

/** Everything a bound view in this document is authorized under; re-checked on every read. */
type BoundAuthority = Readonly<{
  owner: number;
  accountId: string;
  scope: ListingScope;
  fenceRaw: string;
  journalRaw: string;
  attemptId: string;
  credential: string;
  startedAt: number;
  expiresAt: number;
}>;

/**
 * This tab's own sealed question after a reload in a writer conflict. It was opened under the server-issued grant
 * (authority and expiry) above every revision floor and is the journal's own conflicted seal. It stays bound to the
 * exact authority it was opened under, the sealed envelope bytes and the seal identity, all re-checked on every
 * read and before every copy. Display and copy only: it is never written anywhere.
 */
type HeldConflictText = Readonly<{
  authority: BoundAuthority;
  listingId: string;
  destination: string;
  revision: number;
  sealId: string;
  envelopeRaw: string;
  question: string;
}>;

type LiveActivation = Readonly<{
  activationId: string;
  epoch: number;
}>;

type WriterReadiness =
  | Readonly<{ live: LiveActivation; state: WriterRecord }>
  | Readonly<{ live: undefined; state: WriterRecord }>;

type AdoptedFence =
  | Readonly<{ kind: 'settled'; state: WriterRecord }>
  | Readonly<{ kind: 'base'; state: WriterRecord }>;

type ActivationRecoveryOptions = Readonly<{
  accessToken?: string;
  attemptId?: string;
  startedAt?: number;
  expiresAt?: number;
  targetRevision?: number;
}>;

const writerRecordAllowedKeys = new Set([
  'version',
  'flowId',
  'epoch',
  'activationId',
  'acceptedEventId',
  'acceptedRevision',
  'pendingDocument',
  'pendingEdit',
  'pendingBoundRevision',
  'unsentSeal',
  'priorSeals',
  'sealFloor',
  'conflict',
]);

/** Per-operation bound on fenced-writer recoveries, so two tabs cannot fight in a loop. */
const MAX_FENCE_RECOVERIES = 2;
/** Bound on the epochs scanned when recognising a seal's derived event ID in a projection. */
const MAX_EPOCH_SCAN = 64;
/**
 * Bound on remembered unsettled seal identities (latest plus earlier ones). At the bound the oldest is dropped and
 * `sealFloor` rises to its revision: a projection naming an unrecognised edit at or below the floor cannot be shown
 * to be another tab's, so it stops in conflict (never overwriting anything) instead of taking ownership.
 */
const MAX_UNSETTLED_SEALS = 32;

const uuid4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const hex64 = /^[a-f0-9]{64}$/;
const maxReturnRevision = 99_999_999_999_999;

const DISABLED_DEPLOYMENT: ListingContinuityDeployment = Object.freeze({
  marketplaceOrigin: '',
  apiOrigin: '',
  clock: DEFAULT_LISTING_CLOCK_BOUNDS,
});

const continuities = new WeakMap<Document, MarketplaceListingContinuity>();

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= maxReturnRevision;
}

function validPendingDocumentRecord(value: unknown): value is PendingDocumentRecord {
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  return Object.keys(rec).length === 2
    && isNonNegativeInt(rec.compareEpoch)
    && rec.compareEpoch < maxReturnRevision
    && (rec.activationId === null || (typeof rec.activationId === 'string' && canonicalUUID.test(rec.activationId)));
}

function validPendingEditRecord(value: unknown): value is PendingEditRecord {
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  if (typeof rec.bound !== 'boolean'
    || typeof rec.eventId !== 'string' || !canonicalUUID.test(rec.eventId)
    || typeof rec.activationId !== 'string' || !canonicalUUID.test(rec.activationId)
    || !isNonNegativeInt(rec.epoch) || rec.epoch < 1
    || (rec.previousEventId !== null && (typeof rec.previousEventId !== 'string' || !canonicalUUID.test(rec.previousEventId)))
    || !isNonNegativeInt(rec.previousRevision)
    || !isNonNegativeInt(rec.nextRevision)
    || rec.nextRevision <= rec.previousRevision
    || (rec.previousRevision === 0) !== (rec.previousEventId === null)) {
    return false;
  }
  if (rec.bound) {
    return rec.previousRevision >= 1
      && typeof rec.attemptId === 'string'
      && hex64.test(rec.attemptId);
  }
  if (rec.attemptId !== undefined) return false;
  if (rec.previousAttemptId !== undefined && rec.previousAttemptId !== null
    && (typeof rec.previousAttemptId !== 'string' || !hex64.test(rec.previousAttemptId))) return false;
  if (rec.previousCanceled !== undefined && typeof rec.previousCanceled !== 'boolean') return false;
  return true;
}

function validSealId(value: unknown): value is string {
  return typeof value === 'string' && canonicalUUID.test(value);
}

function validSealRecord(value: unknown): value is SealRecord {
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  return Object.keys(rec).length === 2 && isNonNegativeInt(rec.revision) && rec.revision >= 1 && validSealId(rec.sealId);
}

function validConflictRecord(value: unknown): value is ConflictRecord {
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  return Object.keys(rec).length === 2
    && isNonNegativeInt(rec.acceptedRevision)
    && (rec.acceptedRevision === 0
      ? rec.acceptedEventId === null
      : typeof rec.acceptedEventId === 'string' && canonicalUUID.test(rec.acceptedEventId));
}

/**
 * Event ID of a seal under one writer epoch. A re-send under a new epoch gets a NEW event ID, and any tab that
 * holds the same seal record (the same copied local seal) can recognise it in a projection. Equal revision
 * numbers alone never match: a different seal has a different identity.
 */
function deriveEventId(sealId: string, epoch: number, revision: number): string {
  const digest = sha256(utf8ToBytes(`ai-market:listing-writer-event:v1:${sealId}:${epoch}:${revision}`));
  digest[6] = (digest[6] & 0x0f) | 0x40;
  digest[8] = (digest[8] & 0x3f) | 0x80;
  const hex = Array.from(digest.subarray(0, 16), byte => byte.toString(16).padStart(2, '0')).join('');
  digest.fill(0);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** Every remembered own seal identity above `revision`, oldest first, the latest last. */
function ownSeals(state: Pick<WriterRecord, 'unsentSeal' | 'priorSeals'>, above: number): SealRecord[] {
  return [...(state.priorSeals ?? []), ...(state.unsentSeal ? [state.unsentSeal] : [])]
    .filter(seal => seal.revision > above);
}

/**
 * Records a newer local seal as the latest, keeping the previous latest (and earlier ones) as prior seals, bounded.
 * Seals at or below the accepted revision are settled and dropped. Returns the fields to write.
 */
function withNewSeal(state: WriterRecord, seal: SealRecord): Pick<WriterRecord, 'unsentSeal' | 'priorSeals' | 'sealFloor'> {
  const earlier = ownSeals(state, state.acceptedRevision).filter(prior => prior.revision < seal.revision);
  let sealFloor = state.sealFloor ?? 0;
  while (earlier.length > MAX_UNSETTLED_SEALS - 1) sealFloor = Math.max(sealFloor, earlier.shift()!.revision);
  return {
    unsentSeal: seal,
    ...(earlier.length > 0 && { priorSeals: earlier }),
    ...(sealFloor > state.acceptedRevision && { sealFloor }),
  };
}

/** This tab's recorded identity for a local seal at `revision`, if it has one (latest or earlier, never invented). */
function recordedSealAt(state: Pick<WriterRecord, 'unsentSeal' | 'priorSeals'>, revision: number): SealRecord | undefined {
  return ownSeals(state, revision - 1).find(seal => seal.revision === revision);
}

/**
 * Earlier seals plus the pending event's seal, for when that event is folded (fenced or resolved): its recorded
 * identity stays recognisable, and it is never given a second one. Ordered and bounded by keepNewerEvidence.
 */
function priorSealsWithPending(state: WriterRecord): SealRecord[] {
  const pending = state.pendingEdit;
  const folded = pending?.sealId && !recordedSealAt(state, pending.nextRevision)
    ? [{ revision: pending.nextRevision, sealId: pending.sealId }]
    : [];
  return [...(state.priorSeals ?? []), ...folded];
}

function samePendingDocument(a: PendingDocumentRecord | undefined, b: PendingDocumentRecord | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && a.compareEpoch === b.compareEpoch && a.activationId === b.activationId);
}

function samePendingEdit(a: PendingEditRecord | undefined, b: PendingEditRecord | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && a.eventId === b.eventId && a.bound === b.bound
    && a.activationId === b.activationId && a.epoch === b.epoch && a.previousEventId === b.previousEventId
    && a.previousRevision === b.previousRevision && a.nextRevision === b.nextRevision && a.sealId === b.sealId);
}

/**
 * Identity of the writer operation a journal record describes: everything except the local seal evidence the
 * synchronous checkpoint hook adds (seals, `sealFloor`, the pending bound target). A record that differs here was
 * replaced by a different operation (or a conflict), so a completion captured against the old one must not apply.
 */
function sameWriterOperation(current: WriterRecord, expected: WriterRecord): boolean {
  return current.flowId === expected.flowId
    && current.epoch === expected.epoch
    && current.activationId === expected.activationId
    && current.acceptedRevision === expected.acceptedRevision
    && current.acceptedEventId === expected.acceptedEventId
    && samePendingDocument(current.pendingDocument, expected.pendingDocument)
    && samePendingEdit(current.pendingEdit, expected.pendingEdit)
    && (current.conflict === expected.conflict || (current.conflict !== undefined && expected.conflict !== undefined
      && current.conflict.acceptedRevision === expected.conflict.acceptedRevision
      && current.conflict.acceptedEventId === expected.conflict.acceptedEventId));
}

/**
 * Merges a transition's result with the current journal so no newer recovery evidence is lost: one identity per
 * revision (the current journal's recorded identity wins, so a seal never gets a second one), the newest seal as
 * `unsentSeal`, the rest as prior seals within the bound (raising `sealFloor` for any dropped), the higher floor and
 * bound target, and any conflict. Seals at or below the resulting accepted revision are dropped when persisted.
 */
function keepNewerEvidence(current: WriterRecord, next: WriterRecord): WriterRecord {
  const byRevision = new Map<number, SealRecord>();
  for (const seal of ownSeals(next, 0)) byRevision.set(seal.revision, seal);
  for (const seal of ownSeals(current, 0)) byRevision.set(seal.revision, seal);
  const seals = [...byRevision.values()]
    .filter(seal => seal.revision > next.acceptedRevision)
    .sort((a, b) => a.revision - b.revision);
  let sealFloor = Math.max(current.sealFloor ?? 0, next.sealFloor ?? 0);
  while (seals.length > MAX_UNSETTLED_SEALS) sealFloor = Math.max(sealFloor, seals.shift()!.revision);
  const pendingBoundRevision = Math.max(current.pendingBoundRevision ?? 0, next.pendingBoundRevision ?? 0);
  const conflict = next.conflict ?? current.conflict;
  const { unsentSeal: _unsent, priorSeals: _prior, sealFloor: _floor, pendingBoundRevision: _target, conflict: _conflict,
    ...rest } = next;
  return {
    ...rest,
    ...(pendingBoundRevision > 0 && { pendingBoundRevision }),
    ...(seals.length > 0 && { unsentSeal: seals[seals.length - 1] }),
    ...(seals.length > 1 && { priorSeals: seals.slice(0, -1) }),
    ...(sealFloor > 0 && { sealFloor }),
    ...(conflict !== undefined && { conflict }),
  };
}

/** True when the projection's accepted edit is one of this tab's own seals (same identity, not just revision). */
function projectionNamesOwnSeal(state: WriterRecord, projection: ListingWriterProjection): boolean {
  const { acceptedRevision, acceptedEventId, currentEpoch } = projection;
  if (acceptedEventId === null) return false;
  const seals: Array<{ sealId?: string; eventId?: string; epoch?: number }> = [];
  if (state.pendingEdit && state.pendingEdit.nextRevision === acceptedRevision) {
    seals.push({ sealId: state.pendingEdit.sealId, eventId: state.pendingEdit.eventId, epoch: state.pendingEdit.epoch });
  }
  for (const own of ownSeals(state, acceptedRevision - 1)) {
    if (own.revision === acceptedRevision) seals.push({ sealId: own.sealId });
  }
  for (const seal of seals) {
    if (seal.eventId === acceptedEventId) return true;
    if (!seal.sealId) continue;
    const floor = Math.max(1, Math.min(state.epoch, seal.epoch ?? state.epoch), currentEpoch - MAX_EPOCH_SCAN);
    for (let epoch = currentEpoch; epoch >= floor; epoch--) {
      if (deriveEventId(seal.sealId, epoch, acceptedRevision) === acceptedEventId) return true;
    }
  }
  return false;
}

/**
 * True when `eventId` at `revision` is this tab's own accepted edit, in-flight event or one of its remembered seals
 * under any recent epoch. Revision numbers alone never match.
 */
function ownsAcceptedEvent(state: WriterRecord, revision: number, eventId: string): boolean {
  if (state.acceptedRevision === revision && state.acceptedEventId === eventId) return true;
  if (state.pendingEdit?.nextRevision === revision && state.pendingEdit.eventId === eventId) return true;
  return projectionNamesOwnSeal(state, {
    acceptedRevision: revision,
    acceptedEventId: eventId,
    currentEpoch: state.epoch + MAX_EPOCH_SCAN,
    serverTime: 0,
  });
}

function parseWriterRecord(raw: string | null, expectedFlowId: string): WriterRecord | undefined {
  if (!raw || raw.length > 8192) return;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return;
    const rec = parsed as Record<string, unknown>;
    if (!Object.keys(rec).every(key => writerRecordAllowedKeys.has(key))) return;
    if (rec.version !== 1
      || rec.flowId !== expectedFlowId
      || typeof rec.flowId !== 'string'
      || !uuid4.test(rec.flowId)
      || !isNonNegativeInt(rec.epoch)
      || (rec.activationId !== null && (typeof rec.activationId !== 'string' || !canonicalUUID.test(rec.activationId)))
      || (rec.acceptedEventId !== null && (typeof rec.acceptedEventId !== 'string' || !canonicalUUID.test(rec.acceptedEventId)))
      || !isNonNegativeInt(rec.acceptedRevision)
      || (rec.acceptedRevision === 0) !== (rec.acceptedEventId === null)) {
      return;
    }
    if (rec.pendingDocument !== undefined && !validPendingDocumentRecord(rec.pendingDocument)) return;
    if (rec.pendingEdit !== undefined && !validPendingEditRecord(rec.pendingEdit)) return;
    if (rec.pendingBoundRevision !== undefined
      && (!isNonNegativeInt(rec.pendingBoundRevision) || rec.pendingBoundRevision < 1)) {
      return;
    }
    if (rec.pendingEdit !== undefined && (rec.pendingEdit as Record<string, unknown>).sealId !== undefined
      && !validSealId((rec.pendingEdit as Record<string, unknown>).sealId)) return;
    if (rec.unsentSeal !== undefined && !validSealRecord(rec.unsentSeal)) return;
    if (rec.priorSeals !== undefined && (!Array.isArray(rec.priorSeals) || rec.priorSeals.length === 0
      || rec.priorSeals.length >= MAX_UNSETTLED_SEALS || !rec.priorSeals.every(validSealRecord))) return;
    if (rec.sealFloor !== undefined && (!isNonNegativeInt(rec.sealFloor) || rec.sealFloor < 1)) return;
    if (rec.conflict !== undefined && !validConflictRecord(rec.conflict)) return;
    const unsentSeal = rec.unsentSeal !== undefined && (rec.unsentSeal as SealRecord).revision > (rec.acceptedRevision as number)
      ? rec.unsentSeal as SealRecord
      : undefined;
    const pendingBoundRevision = typeof rec.pendingBoundRevision === 'number' && rec.pendingBoundRevision > rec.acceptedRevision
      ? rec.pendingBoundRevision
      : undefined;
    const priorSeals = (rec.priorSeals as SealRecord[] | undefined)
      ?.filter(seal => seal.revision > (rec.acceptedRevision as number));
    const sealFloor = typeof rec.sealFloor === 'number' && rec.sealFloor > rec.acceptedRevision ? rec.sealFloor : undefined;
    return {
      version: 1,
      flowId: rec.flowId,
      epoch: rec.epoch,
      activationId: rec.activationId as string | null,
      acceptedEventId: rec.acceptedEventId as string | null,
      acceptedRevision: rec.acceptedRevision,
      ...(rec.pendingDocument !== undefined && { pendingDocument: rec.pendingDocument as PendingDocumentRecord }),
      ...(rec.pendingEdit !== undefined && { pendingEdit: rec.pendingEdit as PendingEditRecord }),
      ...(pendingBoundRevision !== undefined && { pendingBoundRevision }),
      ...(unsentSeal !== undefined && { unsentSeal }),
      ...(priorSeals !== undefined && priorSeals.length > 0 && { priorSeals }),
      ...(sealFloor !== undefined && { sealFloor }),
      ...(rec.conflict !== undefined && { conflict: rec.conflict as ConflictRecord }),
    };
  } catch {
    return;
  }
}

/** Names this tab's own last accepted edit, which every non-recover acquisition must prove. */
function acceptedEditProof(state: WriterRecord): { acceptedRevision: number; acceptedEventId: string | null } {
  return { acceptedRevision: state.acceptedRevision, acceptedEventId: state.acceptedEventId };
}

function isAuthLandingPath(pathname: string): boolean {
  return pathname === '/listings' || pathname === '/dashboard';
}

function isForbiddenReconcileRoute(pathname: string): boolean {
  const normalized = pathname.replace(/\/$/, '');
  return normalized === '/support/mailbox-account'
    || normalized === '/auth/verify-email'
    || normalized === '/auth/verify'
    || /^\/auth\/oauth\/[^/]+\/callback$/.test(pathname);
}

export function peekMarketplaceListingContinuity(document: Document): MarketplaceListingContinuity | undefined {
  return continuities.get(document);
}

export function getMarketplaceListingContinuity(document: Document): MarketplaceListingContinuity | undefined {
  if (!isListingContinuityEnabled()) return;
  const existing = continuities.get(document);
  if (existing) return existing;
  const created = createMarketplaceListingContinuity(document);
  continuities.set(document, created);
  return created;
}

export function createMarketplaceListingContinuity(
  document: Document,
  options?: MarketplaceListingContinuityOptions,
): MarketplaceListingContinuity {
  if (!options) {
    const existing = continuities.get(document);
    if (existing) return existing;
  }

  const win = document.defaultView;
  const expectedOriginDocument = options?.originDocument ?? document;
  const deployment = options?.deployment ?? readListingContinuityDeployment() ?? DISABLED_DEPLOYMENT;
  const clock = createListingServerClock(deployment.clock, () => ({
    monotonic: win!.performance.now(),
    wall: (win!.Date ?? Date).now(),
  }));
  const capable = Boolean(
    win && clock.valid && httpsOrigin(deployment.marketplaceOrigin) && httpsOrigin(deployment.apiOrigin)
      && typeof win.fetch === 'function' && typeof win.performance?.now === 'function'
      && typeof win.crypto?.randomUUID === 'function',
  );
  const fetcher: typeof fetch = (input, init) => win!.fetch(input, init);

  const ownerListeners = new Set<() => void>();
  const adapterListeners = new Set<() => void>();
  const revokedFlows = new Set<string>();
  const revokedVisits = new Set<string>();
  const confirmedReceipts = new Set<string>();
  const documentEntryReadback = new Map<string, { readbackRevision: number | undefined; floor: number }>();
  const liveActivations = new Map<string, LiveActivation>();
  /** Writer epoch held when the current return reservation was prepared, per flow. */
  const navigationAuthority = new Map<string, number>();
  const writerStates = new Map<string, WriterRecord>();
  const flowQueues = new Map<string, Promise<void>>();
  const conflictListeners = new Set<() => void>();

  let activeBound: ActiveBoundSession | undefined;
  let activeRequest: AbortController | undefined;
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let replacementRegistrationHref = win?.location.pathname === '/register' ? win.location.href : undefined;
  let registerRefreshEpoch = 0;
  let handledRegisterRefreshEpoch = 0;
  let crossTabSessionEpoch = 0;
  let handledCrossTabSessionEpoch = 0;

  const initialAuth = useAuthStore.getState();
  let lastAuthenticatedAccount = initialAuth.isAuthenticated ? authSessionIdentity(initialAuth) : null;

  const notifyOwner = () => ownerListeners.forEach(listener => listener());
  const notifyAdapter = () => adapterListeners.forEach(listener => listener());
  const notifyAll = () => { notifyOwner(); notifyAdapter(); };
  const notifyConflict = () => conflictListeners.forEach(listener => listener());
  const conflictTextListeners = new Set<() => void>();
  const notifyConflictText = () => conflictTextListeners.forEach(listener => listener());
  let heldConflict: { held: HeldConflictText; value: ListingConflictTextValue } | undefined;
  /** Incremented by every reconcile; only the newest one may keep held conflict text. */
  let reconcileGeneration = 0;
  let heldConflictTimer: ReturnType<typeof setTimeout> | undefined;

  function enqueueFlowOperation<T>(flowId: string, work: () => Promise<T>): Promise<T> {
    const previous = flowQueues.get(flowId) ?? Promise.resolve();
    const result = previous.then(work, work);
    const settled = result.then(() => undefined, () => undefined);
    flowQueues.set(flowId, settled);
    return result;
  }

  function readWriterState(flowId: string): WriterRecord | undefined {
    if (!win) return writerStates.get(flowId);
    try {
      const loaded = parseWriterRecord(win.sessionStorage.getItem(LISTING_WRITER_JOURNAL), flowId);
      if (loaded) writerStates.set(flowId, loaded);
      else writerStates.delete(flowId);
      return loaded;
    } catch {
      return;
    }
  }

  function writeWriterState(record: WriterRecord): boolean {
    return persistWriterState(record) !== undefined;
  }

  /**
   * The ONE way to persist the outcome of an asynchronous writer operation (anything that captured the journal, then
   * awaited). The synchronous checkpoint hook records new customer seals outside the per-flow queue, so the captured
   * record can be out of date after any await. This reloads the current journal, checks that the completed
   * operation's identity is still the one recorded (`expected`), applies only that operation's effect to the CURRENT
   * record, and keeps every newer piece of recovery evidence: the newest unsent seal, earlier unsettled seals (one
   * identity per revision, the recorded one wins), `sealFloor`, the pending bound target and any conflict. When the
   * identity no longer matches it fails closed: nothing is written and the newer record stays.
   */
  function transitionWriterState(
    expected: WriterRecord,
    effect: (current: WriterRecord) => WriterRecord | undefined,
  ): WriterRecord | undefined {
    if (!win || disposed) return;
    const current = readWriterState(expected.flowId);
    if (!current || !sameWriterOperation(current, expected)) return;
    const next = effect(current);
    if (!next || next.flowId !== current.flowId) return;
    return persistWriterState(keepNewerEvidence(current, next));
  }

  function persistWriterState(record: WriterRecord): WriterRecord | undefined {
    if (!win || disposed) return;
    const pendingBoundRevision = record.pendingBoundRevision !== undefined && record.pendingBoundRevision > record.acceptedRevision
      ? record.pendingBoundRevision
      : undefined;
    const unsentSeal = record.unsentSeal !== undefined && record.unsentSeal.revision > record.acceptedRevision
      ? record.unsentSeal
      : undefined;
    const priorSeals = record.priorSeals
      ?.filter(seal => seal.revision > record.acceptedRevision && (!unsentSeal || seal.revision < unsentSeal.revision))
      .slice(-(MAX_UNSETTLED_SEALS - 1));
    const sealFloor = record.sealFloor !== undefined && record.sealFloor > record.acceptedRevision ? record.sealFloor : undefined;
    const normalized: WriterRecord = {
      version: 1,
      flowId: record.flowId,
      epoch: record.epoch,
      activationId: record.activationId,
      acceptedEventId: record.acceptedEventId,
      acceptedRevision: record.acceptedRevision,
      ...(record.pendingDocument !== undefined && { pendingDocument: record.pendingDocument }),
      ...(record.pendingEdit !== undefined && { pendingEdit: record.pendingEdit }),
      ...(pendingBoundRevision !== undefined && { pendingBoundRevision }),
      ...(unsentSeal !== undefined && { unsentSeal }),
      ...(priorSeals !== undefined && priorSeals.length > 0 && { priorSeals }),
      ...(sealFloor !== undefined && { sealFloor }),
      ...(record.conflict !== undefined && { conflict: record.conflict }),
    };
    try {
      const encoded = JSON.stringify(normalized);
      win.sessionStorage.setItem(LISTING_WRITER_JOURNAL, encoded);
      if (win.sessionStorage.getItem(LISTING_WRITER_JOURNAL) !== encoded) return;
      writerStates.set(normalized.flowId, normalized);
      return normalized;
    } catch {
      return;
    }
  }

  async function pauseBeforePendingRetry(signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return false;
    return await new Promise<boolean>(resolve => {
      const onAbort = () => {
        clearTimeout(timer);
        resolve(false);
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve(!signal.aborted);
      }, 25);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  function serverTimeWithinBounds(serverTime: number, options?: ActivationRecoveryOptions): boolean {
    if (options?.startedAt !== undefined && serverTime < options.startedAt) return false;
    if (options?.expiresAt !== undefined && serverTime >= options.expiresAt) return false;
    return true;
  }

  async function replayPendingBoundEditOnReplacement(
    flowSelector: ListingFlowSelector,
    pending: PendingEditRecord,
    credential: string,
    accessToken: string,
    options: ActivationRecoveryOptions | undefined,
    signal: AbortSignal,
  ): Promise<number | undefined> {
    if (!pending.bound || !pending.attemptId || !pending.previousEventId) return;
    for (let attempt = 0; attempt < 4; attempt++) {
      if (signal.aborted || disposed) return;
      const res = await advanceListingBoundCheckpoint(
        fetcher,
        deployment.apiOrigin,
        {
          ...flowSelector,
          attemptId: pending.attemptId,
          eventId: pending.eventId,
          activationId: pending.activationId,
          epoch: pending.epoch,
          previousEventId: pending.previousEventId,
          previousRevision: pending.previousRevision,
          nextRevision: pending.nextRevision,
        },
        credential,
        accessToken,
        signal,
      );
      if (res.status === 'applied') {
        if (!serverTimeWithinBounds(res.serverTime, options)) return;
        return res.acceptedRevision;
      }
      if (res.status !== 'pending' || attempt === 3 || !(await pauseBeforePendingRetry(signal))) {
        return;
      }
    }
  }

  async function ensureLiveWriterActivation(
    flowSelector: ListingFlowSelector,
    credential: string,
    isInitial: boolean,
    signal: AbortSignal,
    recovery?: ActivationRecoveryOptions,
  ): Promise<{ live: LiveActivation; state: WriterRecord } | undefined> {
    if (signal.aborted || disposed || !capable || !win) return;
    const accessToken = recovery?.accessToken;
    const { flowId } = flowSelector;
    let state = readWriterState(flowId);
    if (state?.conflict) return;

    if (isInitial) {
      if (!state) {
        const created: WriterRecord = {
          version: 1,
          flowId,
          epoch: 0,
          activationId: null,
          acceptedEventId: null,
          acceptedRevision: 0,
        };
        if (!writeWriterState(created)) return;
        state = created;
      }
      const existingLive = liveActivations.get(flowId);
      if (existingLive && !state.pendingDocument) {
        return { live: existingLive, state };
      }
      const pendingDoc = state.pendingDocument ?? {
        compareEpoch: state.epoch,
        activationId: win.crypto.randomUUID(),
      };
      if (!state.pendingDocument) {
        const staged: WriterRecord = { ...state, pendingDocument: pendingDoc };
        if (!writeWriterState(staged)) return;
        state = staged;
      }
      const docRes = await deliverListingCheckpointDocument(
        fetcher,
        deployment.apiOrigin,
        {
          ...flowSelector,
          epoch: pendingDoc.compareEpoch,
          activationId: pendingDoc.activationId,
          ...acceptedEditProof(state),
        },
        credential,
        signal,
        accessToken,
      );
      if (docRes.status !== 'applied' || pendingDoc.activationId === null || !serverTimeWithinBounds(docRes.serverTime, recovery)) {
        return;
      }
      const live: LiveActivation = Object.freeze({ activationId: pendingDoc.activationId, epoch: docRes.epoch });
      const activationId = pendingDoc.activationId;
      const committed = transitionWriterState(state, current => ({
        ...current, epoch: docRes.epoch, activationId, pendingDocument: undefined,
      }));
      if (!committed) return;
      liveActivations.set(flowId, live);
      return { live, state: committed };
    }

    if (!state) return;
    const currentLive = liveActivations.get(flowId);
    if (currentLive && !state.pendingDocument) {
      return { live: currentLive, state };
    }
    const settled = await settleReplacementWriter(flowSelector, credential, state, signal, recovery);
    if (!settled) return;
    const acquired = await acquireWithRecovery(flowSelector, credential, settled.state, signal, recovery, true);
    return acquired?.live ? { live: acquired.live, state: acquired.state } : undefined;
  }

  /**
   * Fenced-writer recovery from a writer projection. The tab no longer holds an epoch afterwards.
   * - `settled`: the server's accepted edit is one of this tab's own seals (same seal identity).
   * - `base`: the server's accepted edit is the one this tab's unsent seal descends from.
   * - `conflict`: the server names another tab's edit. It is never overwritten: the conflict is persisted,
   *   automatic writes stop and the tab's own text stays in its local seal.
   */
  async function resolveFence(
    flowId: string,
    expected: WriterRecord,
    projection: ListingWriterProjection,
    recovery?: ActivationRecoveryOptions,
  ): Promise<AdoptedFence | Readonly<{ kind: 'conflict' }> | undefined> {
    if (disposed || !serverTimeWithinBounds(projection.serverTime, recovery)) return;
    liveActivations.delete(flowId);
    const { acceptedRevision, acceptedEventId } = projection;
    let kind: 'settled' | 'base' | 'conflict' | undefined;
    // Decided against the CURRENT journal (the operation that read the projection may have been captured before newer
    // customer seals were recorded), only while it still records the same operation; otherwise nothing is written.
    const resolved = transitionWriterState(expected, state => {
      const pending = state.pendingEdit;
      kind = projectionNamesOwnSeal(state, projection)
        ? 'settled'
        : (acceptedRevision === state.acceptedRevision && acceptedEventId === state.acceptedEventId)
          || (pending !== undefined && pending.previousRevision === acceptedRevision && pending.previousEventId === acceptedEventId)
          ? 'base'
          : 'conflict';
      const boundTarget = Math.max(state.pendingBoundRevision ?? 0, pending?.bound ? pending.nextRevision : 0);
      const base: WriterRecord = {
        version: 1,
        flowId: state.flowId,
        epoch: state.epoch,
        activationId: null,
        acceptedEventId: state.acceptedEventId,
        acceptedRevision: state.acceptedRevision,
        ...(boundTarget > 0 && { pendingBoundRevision: boundTarget }),
        ...(state.unsentSeal !== undefined && { unsentSeal: state.unsentSeal }),
        // The pending event's seal stays recognisable when the event is folded (merged and ordered on persist).
        priorSeals: priorSealsWithPending(state),
        ...(state.sealFloor !== undefined && { sealFloor: state.sealFloor }),
      };
      return kind === 'conflict'
        ? { ...base, conflict: { acceptedRevision, acceptedEventId } }
        : { ...base, epoch: projection.currentEpoch, acceptedEventId, acceptedRevision };
    });
    if (!resolved || kind === undefined) return;
    if (kind === 'conflict') {
      notifyConflict();
      return { kind };
    }
    return { kind, state: resolved };
  }

  /** Persists a conflict with an edit the server accepts that is not this tab's. Nothing is written to the server. */
  function recordForeignAcceptedEdit(flowId: string, state: WriterRecord, revision: number, eventId: string) {
    liveActivations.delete(flowId);
    navigationAuthority.delete(flowId);
    if (state.conflict) return;
    const recorded = transitionWriterState(state, current => ({
      ...current, activationId: null, conflict: { acceptedRevision: revision, acceptedEventId: eventId },
    }));
    if (recorded) notifyConflict();
  }

  /**
   * Re-sends this document's own activation unchanged with recover:true (a random never-bound activation when
   * this document holds none, which can only read) and resolves the projection. Never mutates server custody.
   */
  async function probeAndResolveFence(
    flowSelector: ListingFlowSelector,
    credential: string,
    signal: AbortSignal,
    recovery?: ActivationRecoveryOptions,
  ): Promise<AdoptedFence | Readonly<{ kind: 'conflict' }> | Readonly<{ kind: 'writer' }> | undefined> {
    if (signal.aborted || disposed || !capable || !win) return;
    const state = readWriterState(flowSelector.flowId);
    if (!state || state.conflict) return;
    const live = liveActivations.get(flowSelector.flowId);
    const probe = await deliverListingCheckpointDocument(
      fetcher,
      deployment.apiOrigin,
      {
        ...flowSelector,
        epoch: live ? live.epoch - 1 : state.epoch,
        activationId: live ? live.activationId : win.crypto.randomUUID(),
        recover: true,
      },
      credential,
      signal,
      recovery?.accessToken,
    );
    if (probe.status === 'applied') {
      return live && probe.epoch === live.epoch && serverTimeWithinBounds(probe.serverTime, recovery)
        ? { kind: 'writer' }
        : undefined;
    }
    if (probe.status === 'unavailable' || signal.aborted) return;
    // The projection describes the server when the probe was answered; it is resolved only against the journal this
    // probe was started under (newer seals recorded meanwhile are kept; any other change fails closed).
    return await resolveFence(flowSelector.flowId, state, probe, recovery);
  }

  /**
   * Acquires an epoch by naming this tab's own last accepted edit. A `stale` reply changed nothing on the server;
   * its projection is resolved and acquisition is retried at most MAX_FENCE_RECOVERIES times. Without `requireLive`,
   * a projection that already settles the target returns without acquiring.
   */
  async function acquireWithRecovery(
    flowSelector: ListingFlowSelector,
    credential: string,
    initial: WriterRecord,
    signal: AbortSignal,
    recovery: ActivationRecoveryOptions | undefined,
    requireLive: boolean,
  ): Promise<WriterReadiness | undefined> {
    let state = initial;
    for (let round = 0; ; round++) {
      const res = await acquireReplacementWriter(flowSelector, credential, state, signal, recovery);
      if (!res) return;
      if (res.status === 'applied') return { live: res.live, state: res.state };
      if (round >= MAX_FENCE_RECOVERIES) return;
      const resolved = await resolveFence(flowSelector.flowId, res.state, res.projection, recovery);
      if (!resolved || resolved.kind === 'conflict') return;
      state = resolved.state;
      if (!requireLive && recovery?.targetRevision !== undefined && state.acceptedRevision >= recovery.targetRevision) {
        return { live: undefined, state };
      }
    }
  }

  /**
   * Settles the writer journal without acquiring a writer epoch whenever no mutation is required.
   * A document that inherited an outstanding event (reload or passive clone) reads back and settles
   * that exact event, leaving the server epoch and the original writer's activation untouched.
   * A new epoch is acquired only when the settled server state is still behind the local target or
   * the journal cannot be settled without fencing an unsealed event.
   */
  async function settleWriterForReadback(
    flowSelector: ListingFlowSelector,
    credential: string,
    signal: AbortSignal,
    recovery?: ActivationRecoveryOptions,
    passive = false,
  ): Promise<WriterReadiness | undefined> {
    if (signal.aborted || disposed || !capable || !win) return;
    const state = readWriterState(flowSelector.flowId);
    if (!state || state.conflict) return;
    const currentLive = liveActivations.get(flowSelector.flowId);
    if (currentLive && !state.pendingDocument) {
      return { live: currentLive, state };
    }
    const settled = await settleReplacementWriter(flowSelector, credential, state, signal, recovery, passive);
    if (!settled) return;
    // Reconcile, reload, focus and readback only read: they never acquire an epoch and never deliver a seal.
    if (passive) return { live: undefined, state: settled.state };
    if (settled.confirmed && !settled.state.pendingDocument && !settled.state.pendingEdit
      && recovery?.targetRevision !== undefined && settled.state.acceptedRevision >= recovery.targetRevision) {
      return { live: undefined, state: settled.state };
    }
    return await acquireWithRecovery(flowSelector, credential, settled.state, signal, recovery, false);
  }

  /**
   * Resolves an uncertain pre-replacement document or edit transition via recover=true and same-event
   * replay of the journaled event. Never mints a new document activation; `confirmed` reports whether the
   * server confirmed an inherited journal transition during this settlement.
   */
  async function settleReplacementWriter(
    flowSelector: ListingFlowSelector,
    credential: string,
    initial: WriterRecord,
    signal: AbortSignal,
    recovery?: ActivationRecoveryOptions,
    passive = false,
  ): Promise<{ state: WriterRecord; confirmed: boolean } | undefined> {
    if (signal.aborted || disposed || !capable || !win) return;
    const accessToken = recovery?.accessToken;
    let state = initial;
    const confirmed = Boolean(state.pendingDocument || state.pendingEdit);

    if (state.pendingDocument) {
      const pendingDoc = state.pendingDocument;
      const probeDoc = await deliverListingCheckpointDocument(
        fetcher,
        deployment.apiOrigin,
        {
          ...flowSelector,
          epoch: pendingDoc.compareEpoch,
          activationId: pendingDoc.activationId,
          recover: true,
        },
        credential,
        signal,
        accessToken,
      );
      if (probeDoc.status === 'applied') {
        if (!serverTimeWithinBounds(probeDoc.serverTime, recovery)) return;
        const resolved = transitionWriterState(state, current => ({
          ...current, epoch: probeDoc.epoch, activationId: pendingDoc.activationId, pendingDocument: undefined,
        }));
        if (!resolved) return;
        state = resolved;
      } else if (probeDoc.status === 'pending') {
        if (!serverTimeWithinBounds(probeDoc.serverTime, recovery)) return;
        if (pendingDoc.activationId !== null && passive) {
          // Completing a staged activation would acquire the writer: left for an explicit mutation.
        } else if (pendingDoc.activationId !== null) {
          const completedDoc = await deliverListingCheckpointDocument(
            fetcher,
            deployment.apiOrigin,
            {
              ...flowSelector,
              epoch: pendingDoc.compareEpoch,
              activationId: pendingDoc.activationId,
              ...acceptedEditProof(state),
            },
            credential,
            signal,
            accessToken,
          );
          if (completedDoc.status !== 'applied' || !serverTimeWithinBounds(completedDoc.serverTime, recovery)) return;
          const resolved = transitionWriterState(state, current => ({
            ...current, epoch: completedDoc.epoch, activationId: pendingDoc.activationId, pendingDocument: undefined,
          }));
          if (!resolved) return;
          state = resolved;
        } else {
          const cleared = transitionWriterState(state, current => ({ ...current, pendingDocument: undefined }));
          if (!cleared) return;
          state = cleared;
        }
      } else if (probeDoc.status === 'stale') {
        // The staged activation can no longer apply. Recover from the projection; never acquire on a foreign edit.
        const resolved = await resolveFence(flowSelector.flowId, state, probeDoc, recovery);
        if (!resolved || resolved.kind === 'conflict') return;
        state = resolved.state;
      } else {
        return;
      }
    }

    if (state.pendingEdit) {
      const pending = state.pendingEdit;
      const mustPreservePending = recovery?.targetRevision === undefined || recovery.targetRevision >= pending.nextRevision;
      let probeEdit: ListingCheckpointEditResult | undefined;
      if (pending.bound) {
        if (!accessToken || !pending.attemptId || !pending.previousEventId
          || (recovery?.attemptId !== undefined && pending.attemptId !== recovery.attemptId)) {
          return;
        }
        probeEdit = await advanceListingBoundCheckpoint(
          fetcher,
          deployment.apiOrigin,
          {
            ...flowSelector,
            attemptId: pending.attemptId,
            eventId: pending.eventId,
            activationId: pending.activationId,
            epoch: pending.epoch,
            previousEventId: pending.previousEventId,
            previousRevision: pending.previousRevision,
            nextRevision: pending.nextRevision,
            recover: true,
          },
          credential,
          accessToken,
          signal,
        );
      } else if (accessToken === undefined) {
        probeEdit = await deliverListingCheckpointEdit(
          fetcher,
          deployment.apiOrigin,
          {
            ...flowSelector,
            eventId: pending.eventId,
            activationId: pending.activationId,
            epoch: pending.epoch,
            previousEventId: pending.previousEventId,
            previousRevision: pending.previousRevision,
            nextRevision: pending.nextRevision,
            ...(pending.previousAttemptId !== undefined && { previousAttemptId: pending.previousAttemptId }),
            ...(pending.previousCanceled !== undefined && { previousCanceled: pending.previousCanceled }),
            recover: true,
          },
          credential,
          signal,
        );
      } else {
        // Post-handoff replacement cannot have an uncommitted anonymous edit past the handoff receipt revision.
        if (mustPreservePending) return;
        probeEdit = { status: 'stale', serverTime: recovery?.startedAt ?? 1 };
      }

      if (probeEdit.status === 'applied') {
        if (!serverTimeWithinBounds(probeEdit.serverTime, recovery)) return;
        const acceptedRevision = probeEdit.acceptedRevision;
        const resolvedEdit = transitionWriterState(state, current => ({
          ...current, acceptedEventId: pending.eventId, acceptedRevision, pendingEdit: undefined,
        }));
        if (!resolvedEdit) return;
        state = resolvedEdit;
      } else if (probeEdit.status === 'pending') {
        if (!serverTimeWithinBounds(probeEdit.serverTime, recovery)) return;
        // A passive reader never delivers: an inherited event that has not reached the server stays journaled.
        if (mustPreservePending && !passive) {
          const replayedRevision = pending.bound
            ? await replayPendingBoundEditOnReplacement(flowSelector, pending, credential, accessToken!, recovery, signal)
            : await dispatchAnonymousEditEvent(
                flowSelector,
                pending,
                credential,
                recovery?.startedAt ?? 0,
                recovery?.expiresAt ?? Number.MAX_SAFE_INTEGER,
                signal,
              );
          if (replayedRevision !== pending.nextRevision) return;
          const resolvedEdit = transitionWriterState(state, current => ({
            ...current, acceptedEventId: pending.eventId, acceptedRevision: replayedRevision, pendingEdit: undefined,
          }));
          if (!resolvedEdit) return;
          state = resolvedEdit;
        }
        // When !mustPreservePending (unsealed pending edit), leave pendingEdit untouched until epoch rotation fences it below.
      } else if (probeEdit.status === 'stale') {
        if (recovery?.targetRevision !== undefined && recovery.targetRevision >= pending.nextRevision) {
          // A sealed event was fenced: settle it if the server holds this seal under any epoch, otherwise
          // re-base onto this tab's own accepted edit, otherwise stop in conflict. Only while the journal still records
          // the event that was probed: a different operation in between fails closed.
          const before = readWriterState(flowSelector.flowId);
          if (!before || !sameWriterOperation(before, state)) return;
          const resolved = await probeAndResolveFence(flowSelector, credential, signal, recovery);
          if (!resolved || resolved.kind === 'conflict' || resolved.kind === 'writer') return;
          state = resolved.state;
        }
      } else {
        return;
      }
    }

    return { state, confirmed };
  }

  async function acquireReplacementWriter(
    flowSelector: ListingFlowSelector,
    credential: string,
    settled: WriterRecord,
    signal: AbortSignal,
    recovery?: ActivationRecoveryOptions,
  ): Promise<
    | Readonly<{ status: 'applied'; live: LiveActivation; state: WriterRecord }>
    | Readonly<{ status: 'stale'; projection: ListingWriterProjection; state: WriterRecord }>
    | undefined
  > {
    if (signal.aborted || disposed || !capable || !win || settled.conflict) return;
    const accessToken = recovery?.accessToken;
    const { flowId } = flowSelector;
    const replacementActivationId = win.crypto.randomUUID();
    const pendingReplacement: PendingDocumentRecord = {
      compareEpoch: settled.epoch,
      activationId: replacementActivationId,
    };
    // Staged on the current journal (the settled record may predate newer seals), only if it is still that record.
    const state = transitionWriterState(settled, current => ({ ...current, pendingDocument: pendingReplacement }));
    if (!state) return;

    const rotRes = await deliverListingCheckpointDocument(
      fetcher,
      deployment.apiOrigin,
      {
        ...flowSelector,
        epoch: pendingReplacement.compareEpoch,
        activationId: replacementActivationId,
        ...acceptedEditProof(state),
      },
      credential,
      signal,
      accessToken,
    );
    if (rotRes.status === 'stale') {
      // Nothing changed on the server: the named accepted edit or the epoch is no longer current.
      return { status: 'stale', projection: rotRes, state };
    }
    if (rotRes.status !== 'applied' || !serverTimeWithinBounds(rotRes.serverTime, recovery)) return;

    const live: LiveActivation = Object.freeze({ activationId: replacementActivationId, epoch: rotRes.epoch });
    // The new epoch fences any earlier unsent event; its seal identity stays recorded.
    const committedReplacement = transitionWriterState(state, current => ({
      ...current, epoch: rotRes.epoch, activationId: replacementActivationId, pendingDocument: undefined,
      pendingEdit: undefined, priorSeals: priorSealsWithPending(current),
    }));
    if (!committedReplacement) return;
    liveActivations.set(flowId, live);
    return { status: 'applied', live, state: committedReplacement };
  }

  async function dispatchAnonymousEditEvent(
    flowSelector: ListingFlowSelector,
    pending: PendingEditRecord,
    credential: string,
    startedAt: number,
    expiresAt: number,
    signal: AbortSignal,
  ): Promise<number | 'stale' | undefined> {
    for (let attempt = 0; attempt < 4; attempt++) {
      if (signal.aborted || disposed) return;
      const res = await deliverListingCheckpointEdit(
        fetcher,
        deployment.apiOrigin,
        {
          ...flowSelector,
          eventId: pending.eventId,
          activationId: pending.activationId,
          epoch: pending.epoch,
          previousEventId: pending.previousEventId,
          previousRevision: pending.previousRevision,
          nextRevision: pending.nextRevision,
          ...(pending.previousAttemptId !== undefined && { previousAttemptId: pending.previousAttemptId }),
          ...(pending.previousCanceled !== undefined && { previousCanceled: pending.previousCanceled }),
        },
        credential,
        signal,
      );
      if (res.status === 'applied') {
        if (res.serverTime < startedAt || res.serverTime >= expiresAt) return;
        return res.acceptedRevision;
      }
      if (res.status === 'stale') return 'stale';
      if (res.status !== 'pending' || attempt === 3 || !(await pauseBeforePendingRetry(signal))) {
        return;
      }
    }
  }

  /** Stages the next anonymous edit; its event ID derives from the seal identity under the live epoch. */
  function stageAnonymousEdit(
    state: WriterRecord,
    live: LiveActivation,
    targetRevision: number,
    reservation: Parameters<ListingAnonymousCheckpointWriter['deliverAcceptedEdit']>[4],
  ): PendingEditRecord {
    // A seal that already has an identity keeps it; only a never-recorded one gets its first.
    const sealId = recordedSealAt(state, targetRevision)?.sealId ?? win!.crypto.randomUUID();
    return Object.freeze({
      bound: false,
      eventId: deriveEventId(sealId, live.epoch, targetRevision),
      activationId: live.activationId,
      epoch: live.epoch,
      previousEventId: state.acceptedRevision === 0 ? null : state.acceptedEventId,
      previousRevision: state.acceptedRevision,
      nextRevision: targetRevision,
      ...(reservation !== undefined && {
        previousAttemptId: reservation.attemptId,
        previousCanceled: reservation.canceled,
      }),
      sealId,
    });
  }

  const checkpointWriter: ListingAnonymousCheckpointWriter = {
    hasLivePendingWork(flowId) {
      if (!liveActivations.has(flowId)) return false;
      const state = readWriterState(flowId);
      return Boolean(state?.pendingEdit || state?.pendingDocument);
    },

    writerConflict: {
      current(flowId) {
        return Boolean(readWriterState(flowId)?.conflict);
      },
      subscribe(listener) {
        conflictListeners.add(listener);
        return () => { conflictListeners.delete(listener); };
      },
    },

    deliverAcceptedEdit(origin, grant, targetRevision, isInitial, reservation, signal) {
      const flowSelector: ListingFlowSelector = {
        flowId: grant.scope.flowId,
        listingId: origin.listingId,
        destination: origin.destination,
      };
      const activationOptions: ActivationRecoveryOptions = {
        startedAt: grant.startedAt,
        expiresAt: grant.expiresAt,
        targetRevision,
      };

      async function deliverOnce(initial: boolean): Promise<number | 'fenced' | undefined> {
        const existing = !initial ? readWriterState(flowSelector.flowId) : undefined;
        if (existing?.conflict) return;
        if (existing && !existing.pendingDocument && !existing.pendingEdit
          && existing.acceptedRevision >= targetRevision
          && (liveActivations.has(flowSelector.flowId) || grant.minimumRevision >= targetRevision)) {
          return existing.acceptedRevision;
        }

        const ready: WriterReadiness | undefined = initial
          ? await ensureLiveWriterActivation(flowSelector, grant.credential, true, signal, activationOptions)
          : await settleWriterForReadback(flowSelector, grant.credential, signal, activationOptions);
        if (!ready) return;
        let { state } = ready;
        const { live } = ready;
        // Settled readback of an already-applied event: no mutation is needed, so no writer epoch is acquired.
        if (!live) return state.acceptedRevision >= targetRevision ? state.acceptedRevision : undefined;

        if (state.pendingEdit) {
          if (state.pendingEdit.bound) return;
          const replayedRevision = await dispatchAnonymousEditEvent(
            flowSelector,
            state.pendingEdit,
            grant.credential,
            grant.startedAt,
            grant.expiresAt,
            signal,
          );
          if (replayedRevision === 'stale') return 'fenced';
          if (replayedRevision === undefined) return;
          const replayed = state.pendingEdit;
          const afterReplay = transitionWriterState(state, current => ({
            ...current, acceptedEventId: replayed.eventId, acceptedRevision: replayedRevision, pendingEdit: undefined,
          }));
          if (!afterReplay) return;
          state = afterReplay;
        }

        if (targetRevision <= state.acceptedRevision) {
          return state.acceptedRevision;
        }
        if ((state.acceptedRevision === 0) !== (state.acceptedEventId === null)) return;

        const staged = transitionWriterState(state, current => ({
          ...current, pendingEdit: stageAnonymousEdit(current, live, targetRevision, reservation),
        }));
        const nextPending = staged?.pendingEdit;
        if (!staged || !nextPending) return;

        const acceptedRevision = await dispatchAnonymousEditEvent(
          flowSelector,
          nextPending,
          grant.credential,
          grant.startedAt,
          grant.expiresAt,
          signal,
        );
        if (acceptedRevision === 'stale') return 'fenced';
        if (acceptedRevision === undefined) return;

        const committed = transitionWriterState(staged, current => ({
          ...current, acceptedEventId: nextPending.eventId, acceptedRevision, pendingEdit: undefined,
        }));
        if (!committed) return;
        return acceptedRevision;
      }

      return enqueueFlowOperation(flowSelector.flowId, async () => {
        for (let round = 0; ; round++) {
          if (signal.aborted || disposed || !capable || !isListingContinuityEnabled() || !win
            || scopeIsRevoked(grant.scope)) return;
          const outcome = await deliverOnce(isInitial && round === 0);
          if (outcome !== 'fenced') return outcome;
          // Fenced-writer recovery: another tab holding the same credentials took the epoch.
          if (round >= MAX_FENCE_RECOVERIES) return;
          const resolved = await probeAndResolveFence(flowSelector, grant.credential, signal, activationOptions);
          if (!resolved || resolved.kind === 'conflict' || resolved.kind === 'writer') return;
          if (resolved.state.acceptedRevision >= targetRevision) return resolved.state.acceptedRevision;
        }
      });
    },

    establishNavigationWriter(origin, grant, revision, signal) {
      const flowSelector: ListingFlowSelector = {
        flowId: grant.scope.flowId,
        listingId: origin.listingId,
        destination: origin.destination,
      };
      const recovery: ActivationRecoveryOptions = {
        startedAt: grant.startedAt,
        expiresAt: grant.expiresAt,
        targetRevision: revision,
      };
      return enqueueFlowOperation(flowSelector.flowId, async () => {
        navigationAuthority.delete(flowSelector.flowId);
        if (signal.aborted || disposed || !capable || !isListingPasswordReturnEnabled() || !win
          || scopeIsRevoked(grant.scope)) return false;
        return await holdNavigationWriter(flowSelector, grant.credential, revision, signal, recovery);
      });
    },

    deliverAcceptedNavigation(origin, fence, credential, operation, receipt, signal) {
      const flowSelector: ListingFlowSelector = {
        flowId: fence.scope.flowId,
        listingId: origin.listingId,
        destination: origin.destination,
      };
      const recovery: ActivationRecoveryOptions = {
        startedAt: fence.startedAt,
        expiresAt: Math.min(fence.expiresAt, receipt.expiresAt),
        targetRevision: operation.revision,
      };
      return enqueueFlowOperation(flowSelector.flowId, async (): Promise<boolean | 'replace'> => {
        if (signal.aborted || disposed || !capable || !isListingPasswordReturnEnabled() || !win
          || scopeIsRevoked(fence.scope)) return false;
        const state = readWriterState(flowSelector.flowId);
        if (!state || state.conflict) return false;
        const live = liveActivations.get(flowSelector.flowId);
        const authority = navigationAuthority.get(flowSelector.flowId);
        // Any applied anonymous acquisition cancels the reservation in the same Redis script. Without the writer
        // held when the reservation was made, this reservation cannot navigate: take the writer, then ask the
        // caller for a replacement reservation that names this one as its predecessor.
        if (!live || (authority !== undefined && authority !== live.epoch)) {
          return await reacquireForReplacement(flowSelector, credential, operation.revision, signal, recovery);
        }
        if (state.pendingEdit || state.pendingDocument || state.acceptedEventId === null
          || state.acceptedRevision !== operation.revision) {
          return false;
        }
        for (let attempt = 0; attempt < 4; attempt++) {
          if (signal.aborted || disposed) return false;
          const navRes = await deliverListingCheckpointNavigation(
            fetcher,
            deployment.apiOrigin,
            {
              ...operation,
              activationId: live.activationId,
              epoch: live.epoch,
              acceptedEventId: state.acceptedEventId,
            },
            fence,
            credential,
            signal,
          );
          if (navRes.status === 'applied') {
            return navRes.attemptId === receipt.attemptId
              && navRes.acceptedRevision === operation.revision
              && navRes.epoch === live.epoch
              && navRes.serverTime >= fence.startedAt
              && navRes.serverTime < Math.min(fence.expiresAt, receipt.expiresAt);
          }
          if (navRes.status === 'stale') break;
          if (navRes.status !== 'pending' || attempt === 3 || !(await pauseBeforePendingRetry(signal))) {
            return false;
          }
        }
        // Re-acquire for this explicit navigation only when the server still holds this tab's accepted edit at the
        // operation revision. A still-current writer (the reservation itself is stale) or any other edit refuses.
        const resolved = await probeAndResolveFence(flowSelector, credential, signal, recovery);
        if (!resolved || resolved.kind === 'conflict' || resolved.kind === 'writer'
          || resolved.state.acceptedRevision !== operation.revision) return false;
        return await reacquireForReplacement(flowSelector, credential, operation.revision, signal, recovery);
      });
    },
  };

  /**
   * Holds a live writer activation for an explicit navigation at exactly `revision`, acquiring one by naming this
   * tab's accepted edit when none is held. Records the epoch so navigation can tell whether ownership changed
   * after the reservation was made.
   */
  async function holdNavigationWriter(
    flowSelector: ListingFlowSelector,
    credential: string,
    revision: number,
    signal: AbortSignal,
    recovery: ActivationRecoveryOptions,
  ): Promise<boolean> {
    const ready = await ensureLiveWriterActivation(flowSelector, credential, false, signal, recovery);
    if (!ready || signal.aborted || disposed) return false;
    const { live, state } = ready;
    if (state.conflict || state.pendingEdit || state.pendingDocument || state.acceptedEventId === null
      || state.acceptedRevision !== revision) return false;
    navigationAuthority.set(flowSelector.flowId, live.epoch);
    return true;
  }

  async function reacquireForReplacement(
    flowSelector: ListingFlowSelector,
    credential: string,
    revision: number,
    signal: AbortSignal,
    recovery: ActivationRecoveryOptions,
  ): Promise<'replace' | false> {
    navigationAuthority.delete(flowSelector.flowId);
    return await holdNavigationWriter(flowSelector, credential, revision, signal, recovery) ? 'replace' : false;
  }

  function withdrawBound() {
    clearTimeout(expiryTimer);
    expiryTimer = undefined;
    activeRequest?.abort();
    activeRequest = undefined;
    if (activeBound) {
      activeBound.abortController.abort();
      activeBound.key.fill(0);
      activeBound = undefined;
    }
    holdConflictText(undefined);
  }

  /**
   * Replaces the read-only conflict text. It grants no authority: a plain string for display and copying, withdrawn
   * (text and copy action together) whenever its authority no longer holds, on any failed, refused or superseded
   * reauthorization, with the bound session, and at the qualified clock's upper cutoff.
   */
  function holdConflictText(next: HeldConflictText | undefined) {
    if (heldConflict?.held === next) return;
    clearTimeout(heldConflictTimer);
    heldConflictTimer = undefined;
    heldConflict = next && { held: next, value: Object.freeze({
      listingId: next.listingId,
      destination: next.destination,
      question: next.question,
      // Called by the copy handler immediately before writing to the clipboard and before selecting the field.
      stillCurrent: () => heldConflict?.held === next && heldConflictAuthorized(next) ? true : (withdrawHeld(next), false),
    }) };
    if (next) scheduleHeldConflictExpiry(next);
    notifyConflictText();
  }

  function withdrawHeld(held: HeldConflictText) {
    if (heldConflict?.held === held) holdConflictText(undefined);
  }

  /** Same discipline as ordinary bound admission: arm at the clock's upper cutoff, never at a raw wall delay. */
  function scheduleHeldConflictExpiry(held: HeldConflictText) {
    clearTimeout(heldConflictTimer);
    heldConflictTimer = undefined;
    const delay = clock.upperCutoffDelay(held.authority.expiresAt);
    if (delay <= 0) {
      queueMicrotask(() => withdrawHeld(held));
      return;
    }
    heldConflictTimer = setTimeout(() => {
      heldConflictTimer = undefined;
      const now = clock.now();
      if (heldConflict?.held !== held) return;
      if (now === undefined || now >= held.authority.expiresAt || clock.remaining() <= 0 || !heldConflictAuthorized(held)) {
        withdrawHeld(held);
        return;
      }
      scheduleHeldConflictExpiry(held);
    }, delay);
  }

  /**
   * The held text is current only under the shared bound authority, on its destination, while the writer journal
   * still records this exact conflicted seal (revision and seal ID) and the sealed envelope is byte-for-byte the one
   * the text was opened from.
   */
  function heldConflictAuthorized(held: HeldConflictText): boolean {
    if (!win || !boundAuthorityHolds(held.authority) || win.location.pathname !== held.destination) return false;
    const state = readWriterState(held.authority.scope.flowId);
    if (!state?.conflict || state.unsentSeal?.revision !== held.revision || state.unsentSeal.sealId !== held.sealId) return false;
    try {
      return win.sessionStorage.getItem(`ai-market:continuity:${held.authority.scope.flowId}`) === held.envelopeRaw;
    } catch {
      return false;
    }
  }

  function currentConflictText() {
    const current = heldConflict;
    if (!current) return;
    if (heldConflictAuthorized(current.held)) return current.value;
    // Read during render: withdraw right after, so every subscriber drops the text and its copy action together.
    queueMicrotask(() => withdrawHeld(current.held));
  }

  function scopeIsRevoked(scope: Pick<ListingScope, 'flowId' | 'visitId'>): boolean {
    return revokedFlows.has(scope.flowId) || revokedVisits.has(scope.visitId)
      || (win ? isListingFlowRevoked(win.sessionStorage, scope) : true);
  }

  function observeRevocation() {
    let revokeTarget: { selector: ListingFlowSelector; credential: string } | undefined;
    if (activeBound) {
      revokedFlows.add(activeBound.scope.flowId);
      revokedVisits.add(activeBound.scope.visitId);
      revokeTarget = {
        selector: {
          flowId: activeBound.scope.flowId,
          listingId: activeBound.scope.resourceId,
          destination: activeBound.scope.destination,
        },
        credential: activeBound.credential,
      };
    }
    withdrawBound();
    clock.invalidate();
    confirmedReceipts.clear();
    documentEntryReadback.clear();
    liveActivations.clear();
    navigationAuthority.clear();
    writerStates.clear();
    replacementRegistrationHref = undefined;
    if (win) {
      try {
        const discovery = readListingDiscovery(win.sessionStorage.getItem(LISTING_TAB_FENCE));
        if (discovery) {
          revokedFlows.add(discovery.scope.flowId);
          revokedVisits.add(discovery.scope.visitId);
          if (!revokeTarget) {
            const cred = readRestoreCredential(win.sessionStorage, discovery.scope);
            if (cred.status === 'found') {
              revokeTarget = {
                selector: {
                  flowId: discovery.scope.flowId,
                  listingId: discovery.scope.resourceId,
                  destination: discovery.scope.destination,
                },
                credential: cred.credential,
              };
            }
          }
        }
      } catch { /* In-memory revocation stays active. */ }
      revokeListingTabContinuity(win.sessionStorage);
    }
    if (capable && !disposed && isListingContinuityEnabled() && revokeTarget) {
      void revokeListingFlow(
        fetcher,
        deployment.apiOrigin,
        revokeTarget.selector,
        revokeTarget.credential,
      );
    }
    notifyAll();
  }

  function scheduleBoundExpiry(cutoff: number) {
    clearTimeout(expiryTimer);
    expiryTimer = undefined;
    if (!capable || disposed) return;
    const delay = clock.upperCutoffDelay(cutoff);
    if (delay <= 0) {
      withdrawBound();
      notifyAdapter();
      return;
    }
    expiryTimer = setTimeout(() => {
      expiryTimer = undefined;
      const now = clock.now();
      if (!activeBound || disposed || now === undefined || now >= activeBound.grant.expiresAt || clock.remaining() <= 0) {
        withdrawBound();
        notifyAdapter();
        return;
      }
      scheduleBoundExpiry(activeBound.grant.expiresAt);
    }, delay);
  }

  function decideDocumentAuthority(request: ListingDocumentDecision): 'active' | 'revoked' | undefined {
    if (disposed || !capable || !isListingContinuityEnabled() || !win) return;
    if (!canonicalUUID.test(request.listingId) || !request.destination || /[?#]/.test(request.destination)
      || validateListingRedirect(request.destination) !== request.destination) return;
    if ('scope' in request) {
      if (scopeIsRevoked(request.scope)) return 'revoked';
      if (request.scope.kind !== 'listing' || request.scope.generation !== '1') return;
    } else {
      try {
        const discovery = readListingDiscovery(win.sessionStorage.getItem(LISTING_TAB_FENCE));
        if (discovery && scopeIsRevoked(discovery.scope)) return 'revoked';
      } catch {
        return;
      }
    }
    if (request.action === 'current'
      && (request.grant.status !== 'active' || request.grant.accountId !== null
        || request.grant.sessionGeneration !== request.scope.generation)) return;
    if (request.action === 'prepare' && (!isListingPasswordReturnEnabled() || !validListingReturnOperation(request.operation))) return;
    if (request.action === 'cancel' && !validListingReturnOperation(request.operation)) return;
    return 'active';
  }

  const admissionProvider = createMarketplaceListingDocumentOwner(document, {
    deployment,
    decide: decideDocumentAuthority,
    canUseOrdinary(resource) {
      if (!capable || disposed || !win || !isListingContinuityEnabled()
        || !canonicalUUID.test(resource.listingId) || validateListingRedirect(resource.destination) !== resource.destination) return false;
      const auth = useAuthStore.getState();
      if (!auth.hydrated || auth.isLoading || auth.pendingTwoFactor) return false;
      const signedIn = auth.isAuthenticated && !!authSessionIdentity(auth);
      if (!signedIn && !settledAnonymousListingOwner(auth)) return false;
      try {
        const storage = win.sessionStorage;
        const raw = storage.getItem(LISTING_TAB_FENCE);
        if (raw === null) return signedIn && storage.getItem(LISTING_RETURN_JOURNAL) === null;
        const discovery = readListingDiscovery(raw);
        if (!discovery || loadListingReturnJournal(storage, discovery).status === 'unavailable') return false;
        // A different listing has its own empty widget. A revoked flow can never supply content.
        const { scope } = discovery;
        if (scope.destination !== resource.destination && scope.resourceId !== resource.listingId) return true;
        return !signedIn && scopeIsRevoked(scope) && storage.getItem(LISTING_RETURN_JOURNAL) === null;
      } catch {
        return false;
      }
    },
    checkpointWriter,
    async resolveNavigation(request, signal) {
      if (disposed || !capable || !isListingContinuityEnabled() || !win) return;
      if (scopeIsRevoked(request.scope)) return 'denied';
      try {
        const discovery = readListingDiscovery(win.sessionStorage.getItem(LISTING_TAB_FENCE));
        if (!discovery || !scopeMatches(discovery.scope, request.scope)) return;
        const credential = readRestoreCredential(win.sessionStorage, request.scope);
        if (credential.status !== 'found') return;
        return await resolveListingReturnNavigation(
          fetcher, deployment.apiOrigin, request.operation, discovery, credential.credential, signal,
        );
      } catch {
        return;
      }
    },
    async abandon(_origin, selector) {
      if (capable && isListingContinuityEnabled()) {
        await abandonListingCheckpointDelivery(fetcher, deployment.apiOrigin, selector);
      }
    },
    async abandonBootstrap() {
      if (capable && isListingContinuityEnabled()) {
        return abandonListingVisitBootstrap(fetcher, deployment.apiOrigin);
      }
    },
    subscribe(invalidate) {
      ownerListeners.add(invalidate);
      return () => { ownerListeners.delete(invalidate); };
    },
  });

  /**
   * The one authority check for anything bound shown in this document: an ordinary bound admission and held
   * conflict text both pass through it on every read. Document, visibility, origin, owner, account, revocation,
   * server-clock window, tab fence, return journal and attempt, and the restore credential must all still match.
   */
  function boundAuthorityHolds(authority: BoundAuthority): boolean {
    if (disposed || !capable || !isListingPasswordReturnEnabled() || !win || win.document !== document
      || document.visibilityState !== 'visible' || win.location.origin !== deployment.marketplaceOrigin
      || admissionProvider.requiresFreshDocument?.() === true || !authSessionOwnerSignalAvailable()
      || authSessionOwner() !== authority.owner || scopeIsRevoked(authority.scope)) return false;

    const auth = useAuthStore.getState();
    if (!auth.hydrated || auth.isLoading || !auth.isAuthenticated || auth.pendingTwoFactor
      || authSessionIdentity(auth) !== authority.accountId || !auth.user?.email_verified_at || !auth.token) return false;
    const tokenClaims = accessTokenSessionClaims(auth.token);
    if (tokenClaims?.sub !== undefined && tokenClaims.sub !== authority.accountId) return false;

    const now = clock.now();
    if (now === undefined || now < authority.startedAt || now >= authority.expiresAt) return false;

    try {
      if (win.sessionStorage.getItem(LISTING_TAB_FENCE) !== authority.fenceRaw) return false;
      const discovery = readListingDiscovery(authority.fenceRaw);
      if (!discovery || !scopeMatches(discovery.scope, authority.scope)) return false;
      const loaded = loadListingReturnJournal(win.sessionStorage, discovery, true);
      if (loaded.status !== 'found' || loaded.raw !== authority.journalRaw || loaded.record.phase !== 'prepared'
        || loaded.record.receipt.attemptId !== authority.attemptId) return false;
      const credential = readRestoreCredential(win.sessionStorage, authority.scope);
      return credential.status === 'found' && credential.credential === authority.credential;
    } catch {
      return false;
    }
  }

  function boundSessionStillCurrent(session: ActiveBoundSession): boolean {
    return boundAuthorityHolds({
      owner: session.authOwner,
      accountId: session.accountId,
      scope: session.scope,
      fenceRaw: session.fenceRaw,
      journalRaw: session.journalRaw,
      attemptId: session.attemptId,
      credential: session.credential,
      startedAt: session.grant.startedAt,
      expiresAt: session.grant.expiresAt,
    });
  }

  function readLocalBoundRevision(session: ActiveBoundSession, allowFallbackTime = false): number | undefined {
    if (!win) return;
    const probe = openCheckpoint({
      scope: session.scope,
      storage: win.sessionStorage,
      authorization: () => session.grant,
      authorizationTime: () => clock.now() ?? (allowFallbackTime ? session.grant.startedAt : undefined),
    }, 'restore', session.credential, session.key);
    if (probe.status !== 'ready') return;
    try {
      const read = probe.checkpoint.read();
      if (read.status === 'active' && read.snapshot.kind === 'listing' && read.snapshot.accountId === session.accountId) {
        return read.snapshot.revision;
      }
    } finally {
      probe.checkpoint.release();
    }
  }

  /**
   * Records durable recovery evidence for a just-written bound envelope. Returns false only when evidence
   * is required but could not be made durable, in which case the caller must refuse the acceptance.
   */
  function recordAcceptedLocalBoundSeal(session: ActiveBoundSession): boolean {
    if (!win || disposed || activeBound !== session) return false;
    const localRevision = readLocalBoundRevision(session, true);
    if (localRevision === undefined) return false;
    if (localRevision <= session.lastRevision) return true;
    const state = readWriterState(session.scope.flowId);
    if (!state) return false;
    if (localRevision <= state.acceptedRevision) return true;

    // Every new local seal gets an identity in the same synchronous write as the envelope, so a native clone that
    // copies storage carries both and either tab can recognise the seal's derived event ID in a projection. A seal
    // that already has a recorded identity keeps it: no seal ever gets a second one.
    const sealId = recordedSealAt(state, localRevision)?.sealId ?? win.crypto.randomUUID();
    const live = liveActivations.get(session.scope.flowId);
    if (!state.conflict && !state.pendingDocument && !state.pendingEdit
      && live && state.activationId === live.activationId && state.epoch === live.epoch
      && state.epoch >= 1 && state.acceptedEventId !== null) {
      const nextPending: PendingEditRecord = Object.freeze({
        bound: true,
        attemptId: session.attemptId,
        eventId: deriveEventId(sealId, live.epoch, localRevision),
        activationId: live.activationId,
        epoch: live.epoch,
        previousEventId: state.acceptedEventId,
        previousRevision: state.acceptedRevision,
        nextRevision: localRevision,
        sealId,
      });
      return writeWriterState({
        ...state,
        pendingEdit: nextPending,
        pendingBoundRevision: localRevision,
        ...withNewSeal(state, { revision: localRevision, sealId }),
      });
    }

    if ((state.pendingBoundRevision ?? 0) < localRevision || (state.unsentSeal?.revision ?? 0) < localRevision) {
      return writeWriterState({
        ...state,
        pendingBoundRevision: Math.max(state.pendingBoundRevision ?? 0, localRevision),
        ...withNewSeal(state, { revision: localRevision, sealId }),
      });
    }
    return true;
  }

  /** Stages the next bound advance; its event ID derives from the seal identity under the live epoch. */
  function stageBoundAdvance(
    state: WriterRecord,
    live: LiveActivation,
    attemptId: string,
    targetRevision: number,
  ): PendingEditRecord | undefined {
    if (state.acceptedEventId === null) return;
    // Delivered under the identity recorded when the customer sealed it; only a never-recorded seal gets its first.
    const sealId = recordedSealAt(state, targetRevision)?.sealId ?? win!.crypto.randomUUID();
    return Object.freeze({
      bound: true,
      attemptId,
      eventId: deriveEventId(sealId, live.epoch, targetRevision),
      activationId: live.activationId,
      epoch: live.epoch,
      previousEventId: state.acceptedEventId,
      previousRevision: state.acceptedRevision,
      nextRevision: targetRevision,
      sealId,
    });
  }

  async function dispatchBoundAdvanceEvent(
    session: ActiveBoundSession,
    pending: PendingEditRecord,
    signal: AbortSignal,
  ): Promise<number | 'stale' | undefined> {
    if (!pending.bound || pending.attemptId !== session.attemptId || !pending.previousEventId) return;
    for (let attempt = 0; attempt < 4; attempt++) {
      if (signal.aborted || disposed || activeBound !== session || !boundSessionStillCurrent(session)) return;
      const dispatchToken = useAuthStore.getState().token;
      if (!dispatchToken) return;
      const res = await advanceListingBoundCheckpoint(
        fetcher,
        deployment.apiOrigin,
        {
          ...session.selection,
          eventId: pending.eventId,
          activationId: pending.activationId,
          epoch: pending.epoch,
          previousEventId: pending.previousEventId,
          previousRevision: pending.previousRevision,
          nextRevision: pending.nextRevision,
        },
        session.credential,
        dispatchToken,
        signal,
      );
      if (res.status === 'applied') {
        if (res.serverTime < session.grant.startedAt
          || res.serverTime >= session.grant.expiresAt
          || activeBound !== session
          || !boundSessionStillCurrent(session)) {
          return;
        }
        return res.acceptedRevision;
      }
      if (res.status === 'stale') return 'stale';
      if (res.status !== 'pending' || attempt === 3 || !(await pauseBeforePendingRetry(signal))) {
        return;
      }
    }
  }

  function acceptBoundRevision(session: ActiveBoundSession, revision: number) {
    if (revision <= session.lastRevision) return;
    session.lastRevision = revision;
    session.grant = Object.freeze({
      ...session.grant,
      minimumRevision: Math.max(session.grant.minimumRevision, revision),
    });
  }

  /**
   * Brings the server to this tab's local bound seal. `explicit` is set only for a customer mutation in this tab (an
   * edit, a send, or the sign-in completion that binds the checkpoint): only then may it acquire a writer epoch, by
   * naming the real accepted edit, and deliver a new seal. A passive call (reconcile, focus, readback) only settles
   * and may replay this document's own already-dispatched event under its own live activation.
   */
  function syncBoundSession(session: ActiveBoundSession, callerSignal?: AbortSignal, explicit = false): Promise<boolean> {
    const flowSelector: ListingFlowSelector = {
      flowId: session.scope.flowId,
      listingId: session.scope.resourceId,
      destination: session.scope.destination,
    };
    return enqueueFlowOperation(flowSelector.flowId, async () => {
      let fenceRecoveries = 0;
      let restaged = 0;
      for (;;) {
        if (callerSignal?.aborted || session.abortController.signal.aborted
          || activeBound !== session || !boundSessionStillCurrent(session) || !win) {
          return false;
        }
        const token = useAuthStore.getState().token;
        if (!token) return false;

        const existing = readWriterState(flowSelector.flowId);
        if (existing?.conflict) return false;
        const localBefore = readLocalBoundRevision(session);
        if (existing && !existing.pendingDocument && !existing.pendingEdit
          && (localBefore === undefined || localBefore <= session.lastRevision)) {
          return localBefore !== undefined && localBefore <= session.lastRevision;
        }

        const signal = callerSignal
          ? AbortSignal.any([session.abortController.signal, callerSignal])
          : session.abortController.signal;
        const recovery: ActivationRecoveryOptions = {
          accessToken: token,
          attemptId: session.attemptId,
          startedAt: session.grant.startedAt,
          expiresAt: session.grant.expiresAt,
          targetRevision: localBefore,
        };
        // Fenced-writer recovery: re-read the projection, settle or re-base, then re-evaluate from the journal.
        const recoverFence = async (): Promise<boolean> => {
          if (++fenceRecoveries > MAX_FENCE_RECOVERIES) return false;
          const resolved = await probeAndResolveFence(flowSelector, session.credential, signal, recovery);
          if (!resolved || resolved.kind === 'conflict' || resolved.kind === 'writer'
            || activeBound !== session || !boundSessionStillCurrent(session)) return false;
          acceptBoundRevision(session, resolved.state.acceptedRevision);
          return true;
        };

        const ready = await settleWriterForReadback(flowSelector, session.credential, signal, recovery, !explicit);
        if (!ready || activeBound !== session || !boundSessionStillCurrent(session)) return false;
        let { state } = ready;
        const { live } = ready;

        acceptBoundRevision(session, state.acceptedRevision);
        // Settled without a writer epoch: a passive reader stops here, keeping any newer local seal unsent.
        if (!live) {
          const local = readLocalBoundRevision(session);
          return local !== undefined && local <= session.lastRevision;
        }

        if (state.pendingEdit) {
          const pending = state.pendingEdit;
          const replayedRevision = await dispatchBoundAdvanceEvent(session, pending, signal);
          if (replayedRevision === 'stale') {
            if (await recoverFence()) continue;
            return false;
          }
          if (replayedRevision === undefined) return false;
          const afterReplay = transitionWriterState(state, current => ({
            ...current, acceptedEventId: pending.eventId, acceptedRevision: replayedRevision, pendingEdit: undefined,
          }));
          if (!afterReplay) return false;
          // Advance lastRevision ONLY to the server's acceptedRevision after acknowledgement of this tab's own event.
          acceptBoundRevision(session, replayedRevision);
          state = afterReplay;
        }

        const localRevision = readLocalBoundRevision(session);
        if (localRevision === undefined) return false;
        if (localRevision <= session.lastRevision) return true;
        if (!explicit || state.acceptedEventId === null || state.acceptedRevision !== session.lastRevision) {
          return false;
        }

        // Staged on the current journal, under the identity recorded when the customer sealed this revision.
        const staged = transitionWriterState(state, current => {
          const nextPending = stageBoundAdvance(current, live, session.attemptId, localRevision);
          return nextPending && {
            ...current,
            pendingEdit: nextPending,
            pendingBoundRevision: Math.max(current.pendingBoundRevision ?? 0, localRevision),
          };
        });
        const nextPending = staged?.pendingEdit;
        if (!staged || !nextPending) {
          // The hook staged this tab's newer seal itself in the meantime: deliver that one, a bounded number of times.
          if (readWriterState(flowSelector.flowId)?.pendingEdit && ++restaged <= MAX_FENCE_RECOVERIES) continue;
          return false;
        }

        const acceptedRevision = await dispatchBoundAdvanceEvent(session, nextPending, signal);
        if (acceptedRevision === 'stale') {
          if (await recoverFence()) continue;
          return false;
        }
        if (acceptedRevision === undefined) return false;

        const committed = transitionWriterState(staged, current => ({
          ...current, acceptedEventId: nextPending.eventId, acceptedRevision, pendingEdit: undefined,
        }));
        if (!committed) return false;
        // Advance lastRevision ONLY to the server's acceptedRevision after acknowledgement of this tab's own event.
        acceptBoundRevision(session, acceptedRevision);
      }
    });
  }

  /**
   * Read-only settlement of the writer journal for a bound reconcile: recover probes and the projection only. It never
   * acquires an epoch and never delivers a seal, so a passive copy cannot disturb the tab that is writing.
   */
  function settleBoundReadback(
    selection: ListingPasswordSelection,
    credential: string,
    grant: ListingBoundGrant,
    targetRevision: number,
    getToken: () => string,
    stillValid: () => boolean,
    signal: AbortSignal,
  ): Promise<WriterRecord | undefined> {
    const flowSelector: ListingFlowSelector = {
      flowId: selection.flowId,
      listingId: selection.listingId,
      destination: selection.destination,
    };
    return enqueueFlowOperation(selection.flowId, async () => {
      if (signal.aborted || disposed || !stillValid() || !win) return;
      const token = getToken();
      if (!token) return;
      const ready = await settleWriterForReadback(flowSelector, credential, signal, {
        accessToken: token,
        attemptId: selection.attemptId,
        startedAt: grant.startedAt,
        expiresAt: grant.expiresAt,
        targetRevision,
      }, true);
      if (!ready || !stillValid()) return;
      return readWriterState(selection.flowId) ?? ready.state;
    });
  }

  function scheduleBoundSync(session: ActiveBoundSession, explicit = false) {
    queueMicrotask(() => {
      if (activeBound === session && !disposed) {
        void syncBoundSession(session, undefined, explicit);
      }
    });
  }

  function ensureBoundAdmission(
    selection: ListingPasswordSelection,
    scope: ListingScope,
    credential: string,
    accountId: string,
    owner: number,
    grant: ListingBoundGrant,
    key: Uint8Array,
    fenceRaw: string,
    journalRaw: string,
    /** This tab's own server-acknowledged revision (from its writer journal), never a bare server revision. */
    acknowledgedRevision: number,
  ): ListingAdmission {
    holdConflictText(undefined);
    if (activeBound && activeBound.attemptId === selection.attemptId && activeBound.accountId === accountId
      && activeBound.authOwner === owner && activeBound.credential === credential
      && scopeMatches(activeBound.scope, scope) && sameBytes(activeBound.key, key)) {
      key.fill(0);
      const mergedGrant: ListingBoundGrant = Object.freeze({
        ...grant,
        expiresAt: Math.min(activeBound.grant.expiresAt, grant.expiresAt),
        minimumRevision: Math.max(activeBound.grant.minimumRevision, grant.minimumRevision),
      });
      activeBound.grant = mergedGrant;
      activeBound.fenceRaw = fenceRaw;
      activeBound.journalRaw = journalRaw;
      activeBound.lastRevision = Math.max(activeBound.lastRevision, acknowledgedRevision);
      scheduleBoundExpiry(mergedGrant.expiresAt);
      scheduleBoundSync(activeBound);
      return activeBound.admission;
    }

    if (activeBound) {
      activeBound.abortController.abort();
      activeBound.key.fill(0);
      activeBound = undefined;
    }

    const sessionKey = new Uint8Array(key);
    key.fill(0);
    const slotName = `ai-market:continuity:${scope.flowId}`;
    const session: ActiveBoundSession = {
      selection,
      attemptId: selection.attemptId,
      accountId,
      authOwner: owner,
      credential,
      scope,
      grant,
      key: sessionKey,
      fenceRaw,
      journalRaw,
      lastRevision: acknowledgedRevision,
      abortController: new AbortController(),
      admission: null as unknown as ListingAdmission,
    };

    const storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = {
      getItem: name => win!.sessionStorage.getItem(name),
      removeItem: name => win!.sessionStorage.removeItem(name),
      setItem(name, value) {
        if (name !== slotName) {
          win!.sessionStorage.setItem(name, value);
          return;
        }
        const previous = win!.sessionStorage.getItem(name);
        win!.sessionStorage.setItem(name, value);
        if (!recordAcceptedLocalBoundSeal(session)) {
          // Without durable recovery evidence the edit must not be reported accepted:
          // restore the previous recoverable envelope and fail the checkpoint write.
          try {
            if (previous === null) win!.sessionStorage.removeItem(name);
            else win!.sessionStorage.setItem(name, previous);
          } catch { /* The checkpoint write still fails below. */ }
          throw new Error('Listing writer journal unavailable');
        }
        // A new envelope is a customer mutation in this tab (an edit, a turn, or binding on sign-in completion).
        scheduleBoundSync(session, true);
      },
    };

    /** The last question whose Idempotency-Key the server has not finished with, for an exact retry. */
    let retainedTurn: { question: string; locale: string; key: string } | undefined;
    const admission: ListingAdmission = {
      operation: 'restore',
      authOwner: owner,
      credential,
      key: sessionKey,
      managedStream: true,
      writerConflict: {
        current: () => Boolean(readWriterState(scope.flowId)?.conflict),
        subscribe(listener) {
          conflictListeners.add(listener);
          return () => { conflictListeners.delete(listener); };
        },
      },
      options: {
        scope,
        storage,
        now: () => clock.now() ?? session.grant.expiresAt,
        authorizationTime() {
          if (activeBound !== session || !boundSessionStillCurrent(session)) return;
          const now = clock.now();
          return now !== undefined && now >= session.grant.startedAt && now < session.grant.expiresAt ? now : undefined;
        },
        authorization(checkedScope, checkedCredential) {
          if (activeBound !== session || checkedCredential !== credential || !scopeMatches(checkedScope, scope)
            || !boundSessionStillCurrent(session)) {
            return { status: 'unavailable' };
          }
          return session.grant;
        },
      },
      async streamQuestion(question, locale, signal) {
        if (activeBound !== session || signal.aborted || !boundSessionStillCurrent(session)) {
          throw new Error('Listing Q&A unavailable');
        }
        const synced = await syncBoundSession(session, signal, true);
        if (!synced || activeBound !== session || signal.aborted || !boundSessionStillCurrent(session)) {
          throw new Error('Listing Q&A unavailable');
        }
        const token = useAuthStore.getState().token;
        if (!token) throw new Error('Listing Q&A unavailable');
        // Retrying the exact question reuses its key until the server is finished with it; any other question,
        // or one asked after its key was consumed, gets a fresh key.
        const retry = retainedTurn?.question === question && retainedTurn.locale === locale ? retainedTurn : undefined;
        const idempotencyKey = retry?.key ?? win!.crypto.randomUUID();
        retainedTurn = undefined;
        const { response, keyConsumed } = await streamBoundListingQuestion(
          fetcher,
          deployment.apiOrigin,
          session.selection,
          session.grant,
          question,
          locale,
          token,
          signal,
          idempotencyKey,
        );
        if (!keyConsumed) retainedTurn = { question, locale, key: idempotencyKey };
        if (activeBound !== session || signal.aborted || !boundSessionStillCurrent(session)) {
          if ('body' in response) void response.body.cancel().catch(() => undefined);
          throw new Error('Listing Q&A unavailable');
        }
        return response;
      },
    };

    session.admission = admission;
    activeBound = session;
    scheduleBoundExpiry(grant.expiresAt);
    scheduleBoundSync(session);
    return admission;
  }

  function refreshAuthFromCrossTab(onMatchingRegister: boolean, action: 'hydrate' | 'refresh') {
    if (currentSessionRefresh()) return;
    if (onMatchingRegister) {
      if (handledRegisterRefreshEpoch >= registerRefreshEpoch) return;
      handledRegisterRefreshEpoch = registerRefreshEpoch;
      handledCrossTabSessionEpoch = crossTabSessionEpoch;
    } else {
      if (handledCrossTabSessionEpoch >= crossTabSessionEpoch) return;
      handledCrossTabSessionEpoch = crossTabSessionEpoch;
    }
    const store = useAuthStore.getState();
    void (action === 'hydrate' ? store.hydrate() : store.refreshAuth()).catch(() => undefined);
  }

  const returnAdapter: ListingReturnAdapter = {
    prepare() {
      // HTTP return preparation runs exclusively through the document owner's async navigateReturn.
      return false;
    },
    async reconcile(origin, signal) {
      const generation = ++reconcileGeneration;
      let reheld = false;
      try {
        return await reconcileOnce(origin, signal, () => { reheld = true; });
      } finally {
        // A failed, refused or superseded reauthorization withdraws held text and its copy action at once. Only the
        // newest reconcile decides; a later successful one holds the text again.
        if (generation === reconcileGeneration && !reheld) holdConflictText(undefined);
        notifyConflictText();
      }
    },
    conflictText: {
      current: currentConflictText,
      subscribe(listener) {
        conflictTextListeners.add(listener);
        return () => { conflictTextListeners.delete(listener); };
      },
    },
    isCurrent(completion, origin) {
      if (!activeBound || completion.admission !== activeBound.admission
        || completion.id !== activeBound.attemptId || completion.accountId !== activeBound.accountId
        || !win || origin.document !== expectedOriginDocument || win.location.pathname !== origin.pathname
        || isForbiddenReconcileRoute(origin.pathname)) return false;
      const { destination } = completion.intent.scope;
      const allowedRoute = origin.pathname === destination || isAuthLandingPath(origin.pathname)
        || (origin.pathname === '/register' && exactListingAuthRedirect(win.location, destination));
      return allowedRoute && boundSessionStillCurrent(activeBound);
    },
    subscribe(invalidate) {
      adapterListeners.add(invalidate);
      return () => { adapterListeners.delete(invalidate); };
    },
  };

  async function reconcileOnce(
    origin: Parameters<ListingReturnAdapter['reconcile']>[0],
    signal: AbortSignal,
    markHeld: () => void,
  ): ReturnType<ListingReturnAdapter['reconcile']> {
    {
      if (signal.aborted || disposed || !capable || !isListingPasswordReturnEnabled() || !win
        || origin.document !== expectedOriginDocument || win.document !== document
        || document.visibilityState !== 'visible' || win.location.origin !== deployment.marketplaceOrigin
        || win.location.pathname !== origin.pathname || admissionProvider.requiresFreshDocument?.() === true
        || !authSessionOwnerSignalAvailable() || isForbiddenReconcileRoute(origin.pathname)) {
        return { status: 'unavailable' };
      }

      if (replacementRegistrationHref && win.location.href !== replacementRegistrationHref) {
        replacementRegistrationHref = undefined;
      }

      let fenceRaw: string | null;
      try {
        fenceRaw = win.sessionStorage.getItem(LISTING_TAB_FENCE);
      } catch {
        return { status: 'unavailable' };
      }
      const discovery = readListingDiscovery(fenceRaw);
      if (!fenceRaw || !discovery || scopeIsRevoked(discovery.scope)) return { status: 'unavailable' };

      const loaded = loadListingReturnJournal(win.sessionStorage, discovery, true);
      if (loaded.status === 'found' && loaded.record.phase === 'canceled') return { status: 'interrupted' };
      if (loaded.status !== 'found' || loaded.record.phase !== 'prepared'
        || !scopeMatches(loaded.record.scope, discovery.scope)) return { status: 'unavailable' };

      const journal = loaded.record;
      const { destination } = journal.scope;
      if (!destination || /[?#]/.test(destination) || validateListingRedirect(destination) !== destination) {
        return { status: 'unavailable' };
      }

      const credentialRead = readRestoreCredential(win.sessionStorage, journal.scope);
      if (credentialRead.status !== 'found') return { status: 'unavailable' };
      const credential = credentialRead.credential;

      const onDestination = origin.pathname === destination;
      const onLanding = isAuthLandingPath(origin.pathname);
      const onMatchingRegister = origin.pathname === '/register' && exactListingAuthRedirect(win.location, destination);
      const onMatchingLogin = origin.pathname === '/login' && exactListingAuthRedirect(win.location, destination);
      if (!onDestination && !onLanding && !onMatchingRegister) {
        if (onMatchingLogin) {
          const loginAuth = useAuthStore.getState();
          if (loginAuth.hydrated && !loginAuth.isLoading && !loginAuth.pendingTwoFactor && !loginAuth.isAuthenticated) {
            refreshAuthFromCrossTab(false, 'hydrate');
          }
          return { status: 'pending' };
        }
        return origin.pathname === '/login' ? { status: 'pending' } : { status: 'wrong-flow' };
      }

      const auth = useAuthStore.getState();
      if (!auth.hydrated || auth.isLoading || auth.pendingTwoFactor) return { status: 'pending' };
      if (!auth.isAuthenticated || !auth.token || !auth.user?.id) {
        refreshAuthFromCrossTab(onMatchingRegister, 'hydrate');
        return { status: 'pending' };
      }

      const accountId = authSessionIdentity(auth);
      const tokenClaims = accessTokenSessionClaims(auth.token);
      if (!accountId || !canonicalUUID.test(accountId) || (tokenClaims?.sub !== undefined && tokenClaims.sub !== accountId)) {
        return { status: 'unavailable' };
      }

      if (!auth.user.email_verified_at) {
        refreshAuthFromCrossTab(onMatchingRegister, 'refresh');
        return { status: 'pending' };
      }

      const observedOwner = authSessionOwner();
      const observedToken = auth.token;
      const observedHref = win.location.href;
      const requestController = new AbortController();
      activeRequest?.abort();
      activeRequest = requestController;
      const combinedSignal = AbortSignal.any([signal, requestController.signal]);

      const stillSameContext = () => {
        if (combinedSignal.aborted || activeRequest !== requestController || disposed || !capable
          || !isListingPasswordReturnEnabled() || origin.document !== expectedOriginDocument
          || win.document !== document || document.visibilityState !== 'visible'
          || win.location.origin !== deployment.marketplaceOrigin || win.location.pathname !== origin.pathname
          || (!onDestination && win.location.href !== observedHref)
          || admissionProvider.requiresFreshDocument?.() === true
          || !authSessionOwnerSignalAvailable() || authSessionOwner() !== observedOwner
          || scopeIsRevoked(journal.scope)) return false;
        const nowAuth = useAuthStore.getState();
        return nowAuth.hydrated && !nowAuth.isLoading && nowAuth.isAuthenticated && !nowAuth.pendingTwoFactor
          && authSessionIdentity(nowAuth) === accountId && Boolean(nowAuth.user?.email_verified_at);
      };

      try {
        const selection: ListingPasswordSelection = {
          flowId: journal.scope.flowId,
          listingId: journal.scope.resourceId,
          destination,
          attemptId: journal.receipt.attemptId,
        };
        const receiptKey = JSON.stringify([selection.attemptId, accountId]);
        const handoffAction = confirmedReceipts.has(receiptKey) ? 'reconcile' : 'handoff';
        const acceptHandoffClock = clock.begin();
        if (!acceptHandoffClock) return { status: 'unavailable' };

        const handoff = await requestListingPasswordHandoff(
          fetcher, deployment.apiOrigin, handoffAction, selection, credential, observedToken, combinedSignal,
        );
        if (!stillSameContext()) return { status: 'unavailable' };
        if (handoff.status !== 'completed') {
          if (handoff.serverTime !== undefined) acceptHandoffClock(handoff.serverTime);
          return { status: handoff.status };
        }
        if (!acceptHandoffClock(handoff.serverTime)) return { status: 'unavailable' };
        if (handoff.accountId !== accountId) return { status: 'wrong-flow' };
        if (handoff.attemptId !== selection.attemptId || handoff.checkpointRevision !== journal.operation.revision) {
          return { status: 'unavailable' };
        }
        confirmedReceipts.add(receiptKey);

        const acceptRestoreClock = clock.begin();
        if (!acceptRestoreClock) return { status: 'unavailable' };
        const restored = await requestListingPasswordRestore(
          fetcher, deployment.apiOrigin, selection, discovery, credential, accountId, handoff.checkpointRevision,
          useAuthStore.getState().token ?? observedToken, combinedSignal,
        );
        if (!restored) return { status: 'unavailable' };
        if (!stillSameContext() || !acceptRestoreClock(restored.serverTime)) {
          restored.key.fill(0);
          return { status: 'unavailable' };
        }

        const probe = openCheckpoint({
          scope: journal.scope,
          storage: win.sessionStorage,
          authorization: () => restored.grant,
          authorizationTime: () => clock.now(),
        }, 'restore', credential, restored.key);
        if (probe.status !== 'ready') {
          restored.key.fill(0);
          return { status: probe.status === 'expired' ? 'expired' : 'unavailable' };
        }
        const checked = probe.checkpoint.read();
        probe.checkpoint.release();
        if (checked.status !== 'active' || checked.snapshot.kind !== 'listing' || !stillSameContext()) {
          restored.key.fill(0);
          return { status: 'unavailable' };
        }

        let approvedGrant = restored.grant;
        let serverApprovedRevision = restored.readbackRevision ?? approvedGrant.minimumRevision;
        let readbackRevision: number | undefined;
        const entryState = documentEntryReadback.get(receiptKey);
        const sealed = checked.snapshot;
        /**
         * A writer conflict refuses recovery by design (another tab's edit is never overwritten), so no admission
         * follows. This tab's own seal ahead of the server is held as read-only text only when it re-opens now under
         * the same server grant, clock and revision floors, and is exactly the journal's conflicted seal. Nothing
         * is written, no floor moves and the document readback entry is left unchanged.
         */
        const holdOwnConflictText = (sameRevision = false) => {
          if (!onDestination || !stillSameContext() || sealed.accountId !== accountId
            || (sameRevision ? sealed.revision < serverApprovedRevision : sealed.revision <= serverApprovedRevision)
            || sealed.revision < restored.grant.minimumRevision
            || (entryState !== undefined && sealed.revision < entryState.floor)
            || (restored.readbackRevision !== undefined && sealed.revision < restored.readbackRevision)) return;
          const conflicted = readWriterState(selection.flowId);
          if (!conflicted?.conflict || conflicted.unsentSeal?.revision !== sealed.revision
            || serverApprovedRevision < conflicted.acceptedRevision) return;
          try {
            if (win.sessionStorage.getItem(LISTING_TAB_FENCE) !== fenceRaw) return;
            const reloaded = loadListingReturnJournal(win.sessionStorage, discovery, true);
            if (reloaded.status !== 'found' || reloaded.raw !== loaded.raw) return;
          } catch {
            return;
          }
          let envelopeRaw: string | null;
          try {
            envelopeRaw = win.sessionStorage.getItem(`ai-market:continuity:${journal.scope.flowId}`);
          } catch {
            return;
          }
          const reopened = openCheckpoint({
            scope: journal.scope,
            storage: win.sessionStorage,
            authorization: () => restored.grant,
            authorizationTime: () => clock.now(),
          }, 'restore', credential, restored.key);
          if (reopened.status !== 'ready' || envelopeRaw === null) return;
          const read = reopened.checkpoint.read();
          reopened.checkpoint.release();
          if (read.status !== 'active' || read.snapshot.kind !== 'listing' || read.snapshot.accountId !== accountId
            || read.snapshot.revision !== sealed.revision || !read.snapshot.draft.question.trim()
            || win.sessionStorage.getItem(`ai-market:continuity:${journal.scope.flowId}`) !== envelopeRaw
            || !stillSameContext()) return;
          const held: HeldConflictText = Object.freeze({
            authority: Object.freeze({
              owner: observedOwner,
              accountId,
              scope: journal.scope,
              fenceRaw,
              journalRaw: loaded.raw,
              attemptId: selection.attemptId,
              credential,
              startedAt: restored.grant.startedAt,
              expiresAt: restored.grant.expiresAt,
            }),
            listingId: journal.scope.resourceId,
            destination: journal.scope.destination,
            revision: sealed.revision,
            sealId: conflicted.unsentSeal.sealId,
            envelopeRaw,
            question: read.snapshot.draft.question,
          });
          // Admitted only through the same validator every later read and copy uses.
          if (!heldConflictAuthorized(held)) return;
          holdConflictText(held);
          markHeld();
        };
        /**
         * Acknowledgement on a bound readback. Runs on EVERY bound readback, for new and existing document entries alike,
         * before admission and before `lastRevision`, the grant floor or the entry floor move. Revision numbers alone
         * never acknowledge anything: only this tab's writer journal (its own server-acknowledged edit) does.
         *
         * - `readbackAcceptedEventId` present, writer record present: the edit the server accepts at
         *   `describedRevision` must be this tab's own (its accepted edit, its in-flight event, or a remembered seal
         *   under a recent epoch). If not, and this tab holds text at or ahead of that revision, it is a conflict: it
         *   is recorded, nothing is written, and the customer sees the conflict notice with their own text, read-only,
         *   and the copy action. If this tab is behind it, Q&A is not available in this tab and nothing is recorded.
         * - Field absent (older server), writer record present: identity cannot be compared here. The tab's own
         *   text is admitted as before, so ordinary single-tab use shows no false conflict, but only the journal's own
         *   acknowledged edit counts as acknowledged (`acknowledgedRevision` below). The customer sees their text and
         *   can edit it; a send first delivers it. A divergent edit from another tab is found by the next explicit
         *   delivery (the server rejects its acquisition proof) and the conflict notice is shown then.
         * - No writer record at all (field present or absent): this tab has no evidence that any edit is its own.
         *   Nothing is admitted or acknowledged; the customer sees that private Q&A is not available in this tab.
         */
        const ownJournal = readWriterState(selection.flowId);
        const describedRevision = restored.readbackRevision ?? restored.grant.minimumRevision;
        if (!ownJournal || describedRevision < ownJournal.acceptedRevision) {
          restored.key.fill(0);
          return { status: 'unavailable' };
        }
        if (restored.readbackAcceptedEventId !== undefined
          && !ownsAcceptedEvent(ownJournal, describedRevision, restored.readbackAcceptedEventId)) {
          if (checked.snapshot.accountId === accountId && checked.snapshot.revision >= describedRevision) {
            recordForeignAcceptedEdit(selection.flowId, ownJournal, describedRevision, restored.readbackAcceptedEventId);
            holdOwnConflictText(checked.snapshot.revision === describedRevision);
          }
          restored.key.fill(0);
          return { status: 'unavailable' };
        }

        if (checked.snapshot.accountId === null) {
          if ((entryState !== undefined && entryState.readbackRevision !== undefined)
            || checked.snapshot.revision !== journal.operation.revision
            || (restored.readbackRevision !== undefined && restored.readbackRevision !== journal.operation.revision)) {
            restored.key.fill(0);
            return { status: 'unavailable' };
          }
          documentEntryReadback.set(receiptKey, { readbackRevision: undefined, floor: checked.snapshot.revision });
        } else if (checked.snapshot.accountId === accountId) {
          if (!onDestination || checked.snapshot.revision <= journal.operation.revision
            || checked.snapshot.revision < approvedGrant.minimumRevision
            || (entryState !== undefined && checked.snapshot.revision < entryState.floor)
            || (restored.readbackRevision !== undefined && checked.snapshot.revision < restored.readbackRevision)) {
            restored.key.fill(0);
            return { status: 'unavailable' };
          }
          if (entryState) {
            readbackRevision = entryState.readbackRevision;
            entryState.floor = checked.snapshot.revision;
          } else {
            const writerState = readWriterState(selection.flowId);
            const needsBoundRecovery = Boolean(
              writerState && (
                writerState.pendingDocument !== undefined
                || writerState.pendingEdit !== undefined
                || checked.snapshot.revision > serverApprovedRevision
              ),
            );
            if (needsBoundRecovery && writerState) {
              const authorizedLocalTarget = Math.max(
                writerState.acceptedRevision,
                writerState.pendingBoundRevision ?? 0,
                writerState.pendingEdit?.bound && writerState.pendingEdit.attemptId === selection.attemptId
                  ? writerState.pendingEdit.nextRevision
                  : 0,
              );
              if (checked.snapshot.revision > authorizedLocalTarget) {
                restored.key.fill(0);
                return { status: 'unavailable' };
              }
              // Read-only: settle what the server already holds. A local seal ahead of it stays unsent and is shown
              // as this tab's own text, ready to edit; only an explicit mutation here may deliver it.
              const settledState = await settleBoundReadback(
                selection,
                credential,
                approvedGrant,
                checked.snapshot.revision,
                () => useAuthStore.getState().token ?? observedToken,
                stillSameContext,
                combinedSignal,
              );
              if (!settledState || settledState.conflict || !stillSameContext()) {
                holdOwnConflictText();
                restored.key.fill(0);
                return { status: 'unavailable' };
              }
              if (settledState.acceptedRevision < serverApprovedRevision
                || checked.snapshot.revision < settledState.acceptedRevision) {
                restored.key.fill(0);
                return { status: 'unavailable' };
              }
              serverApprovedRevision = settledState.acceptedRevision;
              if (serverApprovedRevision > approvedGrant.minimumRevision) {
                approvedGrant = Object.freeze({
                  ...approvedGrant,
                  minimumRevision: serverApprovedRevision,
                });
              }
              try {
                if (win.sessionStorage.getItem(LISTING_TAB_FENCE) !== fenceRaw) {
                  restored.key.fill(0);
                  return { status: 'unavailable' };
                }
                const reloadedJournal = loadListingReturnJournal(win.sessionStorage, discovery, true);
                if (reloadedJournal.status !== 'found' || reloadedJournal.raw !== loaded.raw) {
                  restored.key.fill(0);
                  return { status: 'unavailable' };
                }
              } catch {
                restored.key.fill(0);
                return { status: 'unavailable' };
              }
              const verifyProbe = openCheckpoint({
                scope: journal.scope,
                storage: win.sessionStorage,
                authorization: () => approvedGrant,
                authorizationTime: () => clock.now(),
              }, 'restore', credential, restored.key);
              if (verifyProbe.status !== 'ready') {
                restored.key.fill(0);
                return { status: verifyProbe.status === 'expired' ? 'expired' : 'unavailable' };
              }
              const verified = verifyProbe.checkpoint.read();
              verifyProbe.checkpoint.release();
              if (verified.status !== 'active'
                || verified.snapshot.kind !== 'listing'
                || verified.snapshot.accountId !== accountId
                || verified.snapshot.revision !== checked.snapshot.revision
                || !stillSameContext()) {
                restored.key.fill(0);
                return { status: 'unavailable' };
              }
            }
            if (checked.snapshot.revision < serverApprovedRevision
              || (checked.snapshot.revision > serverApprovedRevision && !needsBoundRecovery)) {
              restored.key.fill(0);
              return { status: 'unavailable' };
            }
            readbackRevision = checked.snapshot.revision;
            documentEntryReadback.set(receiptKey, { readbackRevision, floor: checked.snapshot.revision });
          }
        } else {
          restored.key.fill(0);
          return { status: 'wrong-flow' };
        }

        // Only this tab's own server-acknowledged edit counts as acknowledged, never the server's revision number: a
        // local seal ahead of it (passive recovery admits one) stays unsent until an explicit delivery is acknowledged.
        const acknowledgedRevision = Math.min(serverApprovedRevision, readWriterState(selection.flowId)?.acceptedRevision ?? 0);
        const admission = ensureBoundAdmission(
          selection, journal.scope, credential, accountId, observedOwner,
          approvedGrant, restored.key, fenceRaw, loaded.raw, acknowledgedRevision,
        );
        const intent: ListingReturnIntent = {
          scope: journal.scope,
          revision: journal.operation.revision,
          selection: journal.operation.selection,
        };
        const method: ListingPasswordMethod = handoff.method;
        const isRegistrationReplacement = Boolean(
          onMatchingRegister && replacementRegistrationHref === observedHref
            && method === 'verified-email-sign-in' && handoff.registrationReplacement === true,
        );

        return {
          status: 'completed',
          id: selection.attemptId,
          method,
          accountId,
          intent,
          admission,
          ...(isRegistrationReplacement && { registrationReplacement: true as const }),
          ...(readbackRevision !== undefined && { readbackRevision }),
        } satisfies Completion;
      } finally {
        if (activeRequest === requestController) activeRequest = undefined;
      }
    }
  }

  const stopSignals = installAuthSessionOwnerSignals(notifyAll);
  const stopOwner = subscribeAuthSessionOwner((change, attempt) => {
    if (disposed) return;
    if (change === 'restore') {
      replacementRegistrationHref = undefined;
      liveActivations.clear();
      withdrawBound();
      clock.invalidate();
    } else if (!attempt) {
      registerRefreshEpoch += 1;
      crossTabSessionEpoch += 1;
    }
    notifyAdapter();
  });
  const stopAuth = useAuthStore.subscribe(state => {
    if (disposed) return;
    const nextAccount = state.isAuthenticated ? authSessionIdentity(state) : null;
    const lostSession = lastAuthenticatedAccount !== null && state.hydrated && !state.isLoading && !state.isAuthenticated;
    const switchedAccount = lastAuthenticatedAccount !== null && nextAccount !== null && nextAccount !== lastAuthenticatedAccount;
    if (lostSession || switchedAccount) {
      lastAuthenticatedAccount = lostSession ? null : nextAccount;
      observeRevocation();
      return;
    }
    if (nextAccount !== null) lastAuthenticatedAccount = nextAccount;
    if (activeBound && !boundSessionStillCurrent(activeBound)) {
      withdrawBound();
      notifyAdapter();
    }
  });

  const onVisibilityChange = () => {
    if (disposed) return;
    if (document.visibilityState !== 'visible') {
      withdrawBound();
      clock.invalidate();
      notifyAdapter();
    } else {
      registerRefreshEpoch += 1;
      notifyAdapter();
    }
  };
  const onFocus = (event: Event) => {
    if (disposed || event.target !== win) return;
    registerRefreshEpoch += 1;
    if (replacementRegistrationHref && win?.location.href !== replacementRegistrationHref) {
      replacementRegistrationHref = undefined;
    }
    if (activeBound && boundSessionStillCurrent(activeBound)) {
      scheduleBoundSync(activeBound);
    }
  };
  const onPopState = () => { replacementRegistrationHref = undefined; };
  const onPageHide = () => {
    liveActivations.clear();
    withdrawBound();
    clock.invalidate();
    notifyAdapter();
  };
  const onPageShow = (event: PageTransitionEvent) => {
    if (event.persisted) {
      replacementRegistrationHref = undefined;
      liveActivations.clear();
      withdrawBound();
      clock.invalidate();
      notifyAll();
    }
  };

  document.addEventListener('visibilitychange', onVisibilityChange, true);
  win?.addEventListener('focus', onFocus, true);
  win?.addEventListener('popstate', onPopState, true);
  win?.addEventListener('pagehide', onPageHide, true);
  win?.addEventListener('pageshow', onPageShow, true);

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (continuities.get(document) === created) {
      continuities.delete(document);
    }
    replacementRegistrationHref = undefined;
    liveActivations.clear();
    withdrawBound();
    clock.invalidate();
    admissionProvider.dispose();
    stopAuth();
    stopOwner();
    stopSignals();
    document.removeEventListener('visibilitychange', onVisibilityChange, true);
    win?.removeEventListener('focus', onFocus, true);
    win?.removeEventListener('popstate', onPopState, true);
    win?.removeEventListener('pagehide', onPageHide, true);
    win?.removeEventListener('pageshow', onPageShow, true);
    notifyAll();
  }

  const created: MarketplaceListingContinuity = Object.freeze({
    admissionProvider,
    returnAdapter,
    revoke: observeRevocation,
    dispose,
  });
  if (!options) continuities.set(document, created);
  return created;
}
