'use client';

import { createContext } from 'react';
import { authSessionOwner, subscribeAuthSessionOwner } from '@/lib/auth-session-owner';
import { LISTING_UUID } from '@/lib/listing-http-status';
import { validateListingRedirect } from '@/lib/redirect';
import { useAuthStore } from '@/store/auth';
import { clearRetiredCheckpoint, openCheckpoint, readRestoreCredential, scopeMatches, type QualifiedListingClock } from './checkpoint';
import { selectedListingQuestion, type ListingAdmission, type ListingReturnIntent, type ListingScope } from './listing';
import { LISTING_RETURN_JOURNAL, loadListingReturnJournal, readListingReturnJournal, retireListingReturnJournal, saveListingReturnJournal, type ListingReturnJournal } from './listing-return-journal';
import { encodeListingDiscovery, LISTING_TAB_FENCE, readListingDiscovery, type ListingDiscovery } from './listing-admission-discovery';
import { boundedRequest, bootstrapListingVisit, canonicalUUID, deliverListingCheckpoint, httpsOrigin, listingReturnRequest, readListingCheckpoint,
  readListingClock, requestTimeout, streamListingQuestion, validListingReturnOperation, type ListingReturnEntry,
  type ListingAdmissionSelector, type ListingInitialGrant, type ListingReadbackFence, type ListingReturnReceipt } from './listing-admission-http';
import { createListingServerClock, type ListingClockBounds } from './listing-server-clock';

export type ListingAdmissionResource = Pick<ListingAdmissionSelector, 'listingId' | 'destination'>;
type Resource = ListingAdmissionResource;
export type ListingAdmissionOrigin = Resource & Readonly<{ document: Document; authOwner: number }>;
type Origin = ListingAdmissionOrigin;
type ReturnAuthority = (origin: Origin, scope: ListingScope, action: 'prepare' | 'cancel',
  operation: ListingReturnJournal['operation']) => 'active' | 'revoked' | undefined;
export type ListingNavigationResolution = 'applied' | 'stale' | 'never-sent' | 'pending' | 'unknown' | 'denied' | undefined;
type ResolveNavigation = (origin: Origin, scope: ListingScope, operation: ListingReturnJournal['operation'],
  signal: AbortSignal) => Promise<ListingNavigationResolution>;
export type ListingAnonymousCheckpointReservation = Readonly<{
  attemptId: string | null;
  canceled: boolean;
}>;
export type ListingAnonymousCheckpointWriter = {
  hasLivePendingWork?: (flowId: string) => boolean;
  writerConflict?: {
    current: (flowId: string) => boolean;
    subscribe: (listener: () => void) => () => void;
  };
  deliverAcceptedEdit: (
    origin: Origin,
    grant: ListingInitialGrant,
    targetRevision: number,
    isInitial: boolean,
    reservation: ListingAnonymousCheckpointReservation | undefined,
    signal: AbortSignal,
  ) => Promise<number | undefined>;
  /**
   * Holds the writer for an explicit navigation at exactly `revision` before its reservation is prepared, so that
   * no acquisition (which cancels the reservation on the server) has to happen between prepare and navigation.
   */
  establishNavigationWriter?: (
    origin: Origin,
    grant: ListingInitialGrant,
    revision: number,
    signal: AbortSignal,
  ) => Promise<boolean>;
  /**
   * `true` when the server accepted this exact navigation. `'replace'` when this tab had to take the writer again
   * after the reservation was made, which canceled it: the caller must reconcile the canceled reservation and
   * prepare a replacement naming it before navigating. `false` refuses.
   */
  deliverAcceptedNavigation: (
    origin: Origin,
    fence: ListingReadbackFence,
    credential: string,
    operation: ListingReturnJournal['operation'],
    receipt: ListingReturnReceipt,
    signal: AbortSignal,
  ) => Promise<boolean | 'replace'>;
};
/** Bound on replacement reservations for one sign-in departure; afterwards the departure is canceled visibly. */
export const MAX_NAVIGATION_REPLACEMENTS = 2;
type MarketplaceOwner = Required<Pick<ListingAdmissionProvider, 'bindResource'>> & {
  resolveNavigation: ResolveNavigation;
  checkpointWriter?: ListingAnonymousCheckpointWriter;
};
type Launch = (receipt: ListingReturnReceipt, current: () => boolean) => void;
type Stream = ListingAdmission['streamQuestion'];
type RetiredGrant = Pick<ListingInitialGrant, 'scope' | 'credential' | 'startedAt' | 'sessionGeneration' | 'accountId'>
  & { status: 'revoked' | 'expired' };

export type ListingAdmissionDependencies = {
  /** Exact origins supplied by trusted deployment configuration. */
  deployment: Readonly<{ marketplaceOrigin: string; apiOrigin: string }>;
  /** Server epoch time, advanced by a trusted monotonic clock. Uncertainty returns undefined.
   * With a clock sampler, this is an upper bound and cannot authorize retirement. */
  now: () => number | undefined;
  /** Current anonymous document/resource authority, including admission eligibility after replacement. */
  canStart: (origin: Origin) => boolean;
  /** Independently check the exact grant, current resource, visit and document. Report unavailable on uncertainty. */
  revalidate: (origin: Origin, grant: ListingInitialGrant, signal: AbortSignal) => Promise<ListingInitialGrant | RetiredGrant | undefined>;
  canRestore?: (origin: Origin, scope: ListingScope) => boolean;
  restore?: (origin: Origin, fence: ListingReadbackFence, credential: string, signal: AbortSignal)
    => Promise<{ grant: ListingInitialGrant; key: Uint8Array } | undefined>;
  clock?: {
    refresh: (signal: AbortSignal) => Promise<boolean>;
    invalidate: () => void;
    remaining: () => number;
    upperCutoffDelay?: (deadline: number) => number;
    lowerBound?: () => number | undefined;
  };
  /** Synchronously verify freshness of a published decision before every checkpoint or stream operation. */
  isCurrent: (origin: Origin, grant: ListingInitialGrant) => boolean;
  /** Notify synchronously when owner, resource, grant or clock assurance may change. Return a cleanup function. */
  subscribe: (invalidate: () => void) => () => void;
  /** Source-mapped transport. The owner fences writer generation and revisions on the server. */
  stream: (origin: Origin, grant: ListingInitialGrant, ...args: Parameters<Stream>) => ReturnType<Stream>;
  managedStream?: ListingAdmission['managedStream'];
  /** Reconcile and retire only this original action. Must work when delivery never revealed a grant. */
  abandon: (origin: Origin, selector: ListingAdmissionSelector) => Promise<void>;
  /** Only true confirms that the server retired the visit and cleared its cookie. */
  abandonBootstrap?: (origin: Origin) => Promise<boolean | void>;
};

type Entry = Readonly<Resource & { question: string; pending: boolean; refused?: true }>;
type ReturnHold = Resource & { cancel: () => void; canceling: boolean };
type View = Readonly<{ admission?: ListingAdmission; entry?: Entry; returnHold?: ReturnHold; closed?: true }>;
type AuthorityWatch = { unsubscribe?: () => void };
export const ListingAdmissionInput = createContext<{
  canUseOrdinary?: (resource: Resource) => boolean;
  canEdit: (resource: Resource) => boolean;
  edit: (resource: Resource, question: string) => void;
  observeResource: (resource: Resource) => void;
  entry?: Entry;
  returnHold?: ReturnHold;
  /** Fresh check that this exact entry text may still be shown here; republishes the withdrawal when it may not. */
  entryCurrent?: (resource: Resource, question: string) => boolean;
} | null>(null);
export const ListingAdmissionResourceOwner = createContext<((resource: Resource) => () => void) | undefined>(undefined);
export type ListingAdmissionProvider = {
  canUseOrdinary?: (resource: Resource) => boolean;
  subscribe: (listener: () => void) => () => void;
  snapshot: () => View;
  canEdit: (resource: Resource) => boolean;
  edit: (resource: Resource, question: string) => void;
  observeRoute: (pathname?: string | null) => void;
  observeResource: (resource: Resource) => void;
  bindResource?: (resource: Resource) => () => void;
  /** This tab's own unsent entry text, for this resource and route, same owner, visible and still published. */
  entryCurrent?: (resource: Resource, question: string) => boolean;
  dispose: () => void;
  /** Listing path this document sealed or restored with authorization. Survives later loss. Grants no authority. */
  engagedDestination?: () => string | undefined;
  /** True once a Back/Forward cache restoration retired this document for a fresh replacement. */
  requiresFreshDocument?: () => boolean;
  /** Null means an HTTP return is unavailable. Omission allows the synchronous adapter. */
  navigateReturn?: ((admission: ListingAdmission, intent: ListingReturnIntent, entry: ListingReturnEntry, launch: Launch) => boolean) | null;
};

const VISIT_FENCE = 'ai-market:listing-visit-bootstrap:v1';
const EMPTY: View = Object.freeze({});
const CLOSED: View = Object.freeze({ closed: true });
const providers = new WeakMap<Document, ListingAdmissionProvider>();

export const emptyListingAdmission = () => EMPTY;

export function settledAnonymousListingOwner(auth: ReturnType<typeof useAuthStore.getState>) {
  return auth.hydrated && !auth.isLoading && !auth.isAuthenticated && !auth.user && !auth.token && !auth.pendingTwoFactor;
}

export type HttpListingAdmissionDependencies = Omit<ListingAdmissionDependencies,
  'deployment' | 'now' | 'clock' | 'revalidate' | 'restore' | 'canRestore' | 'stream' | 'managedStream'> & {
  deployment: ListingAdmissionDependencies['deployment'] & { clock: ListingClockBounds };
  canRestore: NonNullable<ListingAdmissionDependencies['canRestore']>;
  /** Independent mutation authority, including for cancellation after document replacement. */
  returnAuthority?: ReturnAuthority;
  /** The marketplace owner synchronously fences mounted resource and auth changes. */
  marketplaceOwner?: MarketplaceOwner;
};

/** Dormant HTTP adapter. The caller supplies independent owner and freshness decisions. */
export function createHttpListingAdmissionProvider(document: Document, deps: HttpListingAdmissionDependencies) {
  const win = document.defaultView;
  const { apiOrigin, marketplaceOrigin, clock: bounds } = deps.deployment;
  const clock = bounds && createListingServerClock(bounds, () => ({
    monotonic: win!.performance.now(), wall: win!.Date.now(),
  }));
  const enabled = !!(clock?.valid && win && httpsOrigin(apiOrigin) && httpsOrigin(marketplaceOrigin)
    && typeof win.fetch === 'function' && typeof win.performance?.now === 'function'
    && typeof deps.canRestore === 'function');
  const fetcher: typeof fetch = (input, init) => win!.fetch(input, init);

  async function read(operation: 'revalidate' | 'restore', fence: ListingReadbackFence, credential: string, signal: AbortSignal) {
    const accept = enabled && !signal.aborted && clock.begin();
    if (!accept) return;
    const result = await readListingCheckpoint(fetcher, apiOrigin, operation, fence, credential, signal);
    if (!result) return;
    if (!signal.aborted && accept(result.serverTime)) return result;
    result.key?.fill(0);
  }

  return createProvider(document, {
    ...deps,
    managedStream: true,
    canStart: origin => enabled && deps.canStart(origin),
    canRestore: (origin, scope) => enabled && deps.canRestore(origin, scope),
    now: () => enabled ? clock.now() : undefined,
    clock: {
      async refresh(signal) {
        const accept = enabled && !signal.aborted && clock.begin();
        if (!accept) return false;
        const serverTime = await readListingClock(fetcher, apiOrigin, signal);
        return serverTime !== undefined && !signal.aborted && accept(serverTime);
      },
      invalidate: () => clock?.invalidate(),
      remaining: () => clock?.remaining() ?? 0,
      upperCutoffDelay: cutoff => clock?.upperCutoffDelay(cutoff) ?? 0,
      lowerBound: () => clock?.lowerBound(),
    },
    async revalidate(_origin, grant, signal) {
      return (await read('revalidate', grant, grant.credential, signal))?.grant;
    },
    async restore(_origin, fence, credential, signal) {
      const restored = await read('restore', fence, credential, signal);
      if (restored?.key) return { grant: restored.grant, key: restored.key };
    },
    stream(origin, grant, question, locale, signal) {
      return streamListingQuestion(fetcher, apiOrigin, origin, grant, question, locale, signal, () => win!.crypto.randomUUID());
    },
  }, enabled ? deps.returnAuthority ?? null : null, deps.marketplaceOwner, enabled ? clock.lowerBound : undefined);
}

export function createListingAdmissionProvider(document: Document, deps: ListingAdmissionDependencies,
  returnAuthority?: ReturnAuthority | null, marketplaceOwner?: HttpListingAdmissionDependencies['marketplaceOwner']): ListingAdmissionProvider {
  return createProvider(document, deps, returnAuthority, marketplaceOwner);
}

function createProvider(document: Document, deps: ListingAdmissionDependencies,
  returnAuthority?: ReturnAuthority | null, marketplaceOwner?: HttpListingAdmissionDependencies['marketplaceOwner'],
  qualifiedLowerBound?: () => number | undefined): ListingAdmissionProvider {
  const existing = providers.get(document);
  if (existing) {
    if (marketplaceOwner) throw new Error('Listing admission already belongs to this document');
    return existing;
  }
  const win = document.defaultView;
  const deployment = deps.deployment;
  const api = deployment?.apiOrigin;
  const market = deployment?.marketplaceOrigin;
  const initialPath = win?.location.pathname;
  const initialOwner = authSessionOwner();
  let bootPathCurrent = true;
  const listeners = new Set<() => void>();
  let view = EMPTY;
  let origin: Origin | undefined;
  let entry: Entry | undefined;
  let selector: ListingAdmissionSelector | undefined;
  let key: Uint8Array | undefined;
  let issued: ListingInitialGrant | undefined;
  let decision: ListingInitialGrant | undefined;
  let deadline = 0;
  let confirmedCutoff = false;
  let minimumRevision = 0;
  let lastAcknowledgedRevision = 0;
  let editSyncChain: Promise<void> = Promise.resolve();
  let activeTurnHold: Promise<void> | undefined;
  let latestTime = 0;
  let clockFailed = false;
  let request: AbortController | undefined;
  let mountedPublication: AbortController | undefined;
  let mountedReaders = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sealed = false;
  let stopped = false;
  let delivering = false;
  let stopWatching: (() => void) | undefined;
  let authority: AuthorityWatch | undefined;
  let discovery: ListingDiscovery | undefined;
  let fenceRaw: string | undefined;
  let restoringDocument = false;
  let samplingClock = false;
  let clockRetry: 'available' | 'pending' | 'used' = 'available';
  let sealedClockRetryUsed = false;
  let returnRecord: ListingReturnJournal | undefined;
  let journalLoaded = false;
  let returnRaw: string | null = null;
  let proposedReturn: { raw: string; record: ListingReturnJournal } | undefined;
  let returnWithdrawn = false;
  let returnRequest: AbortController | undefined;
  let cancelingReturn = false;
  const invalidatedLaunches = new WeakSet<ListingReturnJournal>();
  let heldOrigin: Origin | undefined;
  let heldRecord: ListingReturnJournal | undefined;
  let documentRetired = false;
  let outsideListing = false;
  const recoverSealed = Boolean(marketplaceOwner || returnAuthority);
  let dismissedReturn: ListingReturnJournal | undefined;
  // Request id of a departure that was refused or ran out of replacements before sign-in started, and the
  // canceled record whose notice the customer has since moved past (edit or new attempt). Display only.
  let notStartedRequestId: string | undefined;
  let notStartedNoticeCleared: ListingReturnJournal | undefined;
  // Latched only by a sealed admission or an authorized restore. Later loss keeps the history; it grants nothing.
  let engagedDestination: string | undefined;
  const monotonicNow = () => win!.performance.now();

  function publish(next: View) {
    if (view === next) return;
    view = next;
    listeners.forEach(listener => listener());
  }

  function bindingIsCurrent(expected: Origin) {
    return win?.document === expected.document && win.location.origin === market
      && win.location.pathname === expected.destination && authSessionOwner() === expected.authOwner
      && settledAnonymousListingOwner(useAuthStore.getState());
  }

  function isVisible() {
    return document.visibilityState === 'visible';
  }

  function publishEntry() {
    publish(entry && isVisible() && origin && eligibleToStart(origin) ? { entry, ...(stopped && { closed: true }) } : CLOSED);
  }

  function eligibleToStart(expected: Origin) {
    try { return bindingIsCurrent(expected) && deps.canStart(expected) === true; }
    catch { return false; }
  }

  function time(advanceClock = true) {
    try {
      const value = deps.now();
      if (typeof value === 'number' && Number.isSafeInteger(value) && value >= latestTime && !clockFailed) {
        if (advanceClock) latestTime = value;
        if (marketplaceOwner && advanceClock && view.admission && value >= deadline) suspend();
        return value;
      }
    } catch { /* The clock owner is unavailable. */ }
    if (marketplaceOwner && advanceClock && view.admission) {
      const expected = origin;
      suspend();
      if (deps.clock && expected && sealed && !stopped && !sealedClockRetryUsed) {
        // Spend the retry here so reopening a successful readback cannot restart the cycle.
        sealedClockRetryUsed = true;
        // Let that operation unwind before restoring with a fresh server sample.
        timer = setTimeout(() => {
          if (origin === expected && !request && !returnUnresolved()) void resume(expected);
        }, 0);
      }
    }
    if (advanceClock && !deps.clock) clockFailed = true;
    return undefined;
  }

  function withdraw() {
    const previous = request;
    request = undefined;
    decision = undefined;
    previous?.abort();
  }

  function interruptReturn() {
    const previous = returnRequest;
    returnRequest = undefined;
    cancelingReturn = false;
    previous?.abort();
  }

  function suspend() {
    if (returnUnresolved()) returnWithdrawn = true;
    interruptReturn();
    if (marketplaceOwner && sealed) {
      readbackFailed();
      restoringDocument = true;
    } else withdraw();
    if (deps.clock) {
      clearTimeout(timer);
      deps.clock.invalidate();
    }
    publish(CLOSED);
  }

  function abandon() {
    if (sealed || delivering || !origin || !selector) return;
    const action = selector;
    selector = undefined;
    // The durable tab fence stays until trusted lifecycle integration resolves it.
    try { void deps.abandon(origin, action).catch(() => undefined); } catch { /* Cleanup remains pending. */ }
  }

  function stop(retainInput = false) {
    const keep = retainInput && origin && eligibleToStart(origin);
    if (stopped) {
      if (entry && !keep) {
        entry = undefined;
        unwatchAuthority();
        stopWatching?.();
        publish(CLOSED);
      }
      return;
    }
    stopped = true;
    interruptReturn();
    withdraw();
    clearTimeout(timer);
    deps.clock?.invalidate();
    key?.fill(0);
    key = undefined;
    issued = undefined;
    entry = keep && entry ? { ...entry, pending: false } : undefined;
    if (!entry) {
      unwatchAuthority();
      stopWatching?.();
    }
    publishEntry();
    abandon();
  }

  function clearSlot(grant: ListingInitialGrant, status: RetiredGrant['status']) {
    if (!sealed || !win) return;
    try {
      clearRetiredCheckpoint({ scope: grant.scope, storage: win.sessionStorage,
        authorization: () => ({ status }) }, grant.credential);
    } catch { /* Boot cleanup owns any remaining sealed copy. */ }
  }

  function observePublishedCutoff(cutoff = deadline) {
    const lower = qualifiedLowerBound?.();
    if (lower === undefined || lower < cutoff) return false;
    if (!confirmedCutoff) {
      confirmedCutoff = true;
      clearTimeout(timer);
      key?.fill(0);
      request?.abort();
      retireReturnJournal();
    }
    return true;
  }

  const hasLiveReader = () => mountedReaders > 0 && mountedPublication === request;

  function scheduleExpiry(grant: ListingInitialGrant, now: number) {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!origin || !bindingIsCurrent(origin)) return marketplaceOwner && sealed ? suspend() : stop();
      const observed = time(false);
      if (qualifiedLowerBound && hasLiveReader()) {
        if (observePublishedCutoff() || confirmedCutoff) return;
        if (observed !== undefined && observed >= deadline) return scheduleExpiry(grant, observed);
      }
      if (observed !== undefined && observed < deadline && (!deps.clock || deps.clock.remaining() > 0)) {
        return scheduleExpiry(grant, observed);
      }
      if (deps.clock && (observed === undefined || observed < deadline) && origin && sealed) {
        suspend();
        return void resume(origin);
      }
      // The HTTP clock's upper bound can withdraw access before server expiry.
      if (!deps.clock && observed !== undefined) clearSlot(grant, 'expired');
      if (marketplaceOwner && sealed) {
        const lower = deps.clock?.lowerBound?.();
        if (lower !== undefined && lower >= deadline) return retireReturn();
        return suspend();
      }
      stop(!sealed);
    }, qualifiedLowerBound && hasLiveReader() && now >= deadline ? 25
      : deps.clock?.upperCutoffDelay?.(deadline)
        ?? Math.max(0, Math.min(deadline - now, deps.clock?.remaining() ?? Infinity)));
  }

  function publishedGrant(expected: Origin, binding: ListingInitialGrant) {
    if (stopped || !bindingIsCurrent(expected) || !decision
      || decision.credential !== binding.credential || !scopeMatches(decision.scope, binding.scope)
      || (restoringDocument && !canRestore(expected, binding.scope))) return;
    try {
      if ((returnAuthority !== undefined ? journalCurrent() : win!.sessionStorage.getItem(LISTING_TAB_FENCE) === fenceRaw)
        && deps.isCurrent(expected, decision) === true) return decision;
    } catch { /* The grant owner is unavailable. */ }
  }

  function currentGrant(expected: Origin, binding: ListingInitialGrant) {
    if (confirmedCutoff || (hasLiveReader() && observePublishedCutoff())) return;
    const now = hasLiveReader() ? time(false) : time();
    if (!isVisible() || now === undefined || now < binding.startedAt || now >= deadline) return;
    return publishedGrant(expected, binding);
  }

  async function authorize(expected: Origin, grant: ListingInitialGrant, controller: AbortController) {
    const checked = await deps.revalidate(expected, { ...grant, expiresAt: deadline, minimumRevision }, controller.signal);
    if (request !== controller || controller.signal.aborted || stopped || !isVisible() || !bindingIsCurrent(expected)
      || !checked || checked.credential !== grant.credential || !scopeMatches(checked.scope, grant.scope)
      || checked.accountId !== null || checked.sessionGeneration !== grant.sessionGeneration
      || checked.startedAt !== grant.startedAt) return false;
    if (checked.status === 'revoked' || checked.status === 'expired') {
      clearSlot(grant, checked.status);
      stop();
      return false;
    }
    if (checked.status !== 'active' || !Number.isSafeInteger(checked.expiresAt)
      || checked.expiresAt <= grant.startedAt || checked.expiresAt > deadline || !Number.isSafeInteger(checked.minimumRevision)
      || checked.minimumRevision < minimumRevision || (!sealed && checked.minimumRevision !== 0)) return false;
    // Keep the validated cutoff even if sealing the discovery update fails.
    deadline = checked.expiresAt;
    const now = time();
    if (now === undefined || now < grant.startedAt || now >= deadline) return false;
    minimumRevision = checked.minimumRevision;
    if (!rememberDeadline()) return false;
    decision = Object.freeze({ ...grant, expiresAt: deadline, minimumRevision });
    scheduleExpiry(grant, now);
    return !!currentGrant(expected, grant);
  }

  function currentReservationPredecessor(): ListingAnonymousCheckpointReservation | undefined {
    if (!returnRecord) return { attemptId: null, canceled: false };
    if (returnRecord.phase === 'canceled') return { attemptId: returnRecord.receipt.attemptId, canceled: true };
    if (returnRecord.phase === 'prepared') return { attemptId: returnRecord.receipt.attemptId, canceled: false };
  }

  function readLocalAnonymousRevision(expected: Origin, grant: ListingInitialGrant, material: Uint8Array): number | undefined {
    const opened = openCheckpoint({
      scope: grant.scope,
      storage: win!.sessionStorage,
      authorization: () => publishedGrant(expected, grant) ?? { status: 'unavailable' },
      authorizationTime: () => time(false) ?? time(),
    }, 'restore', grant.credential, material);
    if (opened.status !== 'ready') return;
    try {
      const read = opened.checkpoint.read();
      if (read.status === 'active' && read.snapshot.kind === 'listing' && read.snapshot.accountId === null) {
        return read.snapshot.revision;
      }
    } finally {
      opened.checkpoint.release();
    }
  }

  function enqueueAnonymousEditSync(
    expected: Origin,
    grant: ListingInitialGrant,
    material: Uint8Array,
    publication: AbortController | undefined,
    requiredRevision?: number,
    callerSignal?: AbortSignal,
  ): Promise<boolean> {
    const checkpointWriter = marketplaceOwner?.checkpointWriter;
    if (!checkpointWriter) return Promise.resolve(true);
    let settled = false;
    const task = editSyncChain.then(async () => {
      if (activeTurnHold) {
        await activeTurnHold.catch(() => undefined);
      }
      if (!publication || request !== publication || stopped || confirmedCutoff || !isVisible()
        || !bindingIsCurrent(expected) || callerSignal?.aborted) return;
      const targetRevision = requiredRevision ?? readLocalAnonymousRevision(expected, grant, material);
      if (targetRevision === undefined || targetRevision < 1) return;
      const signals = callerSignal ? [publication.signal, callerSignal] : [publication.signal];
      const combinedSignal = AbortSignal.any(signals);
      const accepted = await checkpointWriter.deliverAcceptedEdit(
        expected,
        grant,
        targetRevision,
        false,
        currentReservationPredecessor(),
        combinedSignal,
      );
      if (accepted === undefined || accepted < targetRevision || request !== publication || stopped || confirmedCutoff) return;
      lastAcknowledgedRevision = Math.max(lastAcknowledgedRevision, accepted);
      minimumRevision = Math.max(minimumRevision, accepted);
      if (decision && decision.credential === grant.credential && scopeMatches(decision.scope, grant.scope)
        && decision.minimumRevision < minimumRevision) {
        decision = Object.freeze({ ...decision, minimumRevision });
      }
      settled = true;
    }).catch(() => undefined);
    editSyncChain = task;
    return task.then(() => settled);
  }

  function admissionFor(expected: Origin, grant: ListingInitialGrant, material: Uint8Array): ListingAdmission {
    // Capture this publication. A suspended/older object can never regain authority.
    const publication = request;
    const slotName = `ai-market:continuity:${grant.scope.flowId}`;
    const checkpointStorage = marketplaceOwner?.checkpointWriter ? {
      getItem: (name: string) => win!.sessionStorage.getItem(name),
      removeItem: (name: string) => win!.sessionStorage.removeItem(name),
      setItem(name: string, value: string) {
        win!.sessionStorage.setItem(name, value);
        if (name !== slotName || !sealed) return;
        queueMicrotask(() => {
          if (request === publication && sealed && !stopped) {
            void enqueueAnonymousEditSync(expected, grant, material, publication);
          }
        });
      },
    } : win!.sessionStorage;
    const canceled = returnRecord?.phase === 'canceled' ? returnRecord : undefined;
    const currentCancellation = () => canceled && request === publication && returnRecord === canceled && journalPermitsReadback();
    const notStarted = canceled && canceled.operation.requestId === notStartedRequestId ? canceled : undefined;
    const effectiveCutoff = (checkpointDeadline: number) => Number.isSafeInteger(checkpointDeadline)
      && checkpointDeadline > grant.startedAt ? Math.min(checkpointDeadline, deadline) : undefined;
    const qualifiedClock: QualifiedListingClock | undefined = qualifiedLowerBound && (checkpointDeadline => {
      const cutoff = effectiveCutoff(checkpointDeadline);
      if (cutoff === undefined) return 'uncertain';
      if (request !== publication) return confirmedCutoff ? 'retired' : 'uncertain';
      if (observePublishedCutoff(cutoff)) return 'expired';
      if (confirmedCutoff) return 'retired';
      const upper = time(false);
      if (upper === undefined) {
        time(); // Keep the existing clock-loss withdrawal and bounded restore.
        return 'uncertain';
      }
      return isVisible() && upper >= grant.startedAt && upper < cutoff ? 'active' : 'uncertain';
    });
    return {
      operation: 'restore',
      authOwner: expected.authOwner,
      credential: grant.credential,
      key: material,
      qualifiedClock,
      qualifiedUpperCutoffDelay: qualifiedClock ? checkpointDeadline => {
        const cutoff = effectiveCutoff(checkpointDeadline);
        return cutoff === undefined ? 0 : (deps.clock?.upperCutoffDelay?.(cutoff) ?? 0);
      } : undefined,
      qualifiedSampleRemaining: qualifiedClock ? deps.clock?.remaining : undefined,
      attachLiveReader: qualifiedClock ? () => {
        if (!publication || publication !== request || confirmedCutoff) return () => {};
        if (mountedPublication !== publication) {
          mountedPublication = publication;
          mountedReaders = 0;
        }
        ++mountedReaders;
        return () => { if (mountedPublication === publication) --mountedReaders; };
      } : undefined,
      requirePreparedReturn: true,
      managedStream: deps.managedStream,
      writerConflict: marketplaceOwner?.checkpointWriter?.writerConflict ? (conflict => ({
        current: () => conflict.current(grant.scope.flowId),
        subscribe: conflict.subscribe,
      }))(marketplaceOwner.checkpointWriter.writerConflict) : undefined,
      anonymousReturn: canceled ? {
        selection() {
          if (currentCancellation() && dismissedReturn !== canceled) {
            return { scope: canceled.scope, revision: canceled.operation.revision, selection: canceled.operation.selection };
          }
        },
        dismiss() { if (currentCancellation()) dismissedReturn = canceled; },
        notStarted: () => Boolean(notStarted && currentCancellation() && notStartedNoticeCleared !== notStarted),
        clearNotice() { if (notStarted) notStartedNoticeCleared = notStarted; },
      } : undefined,
      options: {
        scope: grant.scope,
        storage: checkpointStorage,
        now: () => time(!qualifiedClock) ?? latestTime,
        authorizationTime() {
          if (confirmedCutoff || !isVisible()) return;
          const observed = qualifiedClock ? time(false) : undefined;
          const now = observed ?? time();
          // Withhold checkpoint operations at the upper cutoff without inferring retirement.
          return now !== undefined && (now < grant.startedAt || (deps.clock && now >= deadline)) ? undefined : now;
        },
        authorization(scope, credential) {
          if ((!qualifiedClock && !isVisible()) || !journalPermitsReadback() || request !== publication
            || credential !== grant.credential || !scopeMatches(scope, grant.scope)) {
            return { status: 'unavailable' };
          }
          const current = publishedGrant(expected, grant);
          if (!current) return { status: 'unavailable' };
          return restoringDocument ? { ...current, minimumRevision: Math.max(1, current.minimumRevision) } : current;
        },
      },
      async streamQuestion(question, locale, signal) {
        let active = journalPermitsReadback() && request === publication && currentGrant(expected, grant);
        if (!active || signal.aborted || !publication) throw new Error('Listing Q&A unavailable');
        const fenced = AbortSignal.any([signal, publication.signal]);
        if (marketplaceOwner?.checkpointWriter) {
          const synced = await enqueueAnonymousEditSync(expected, grant, material, publication, undefined, fenced);
          active = journalPermitsReadback() && request === publication && currentGrant(expected, grant);
          if (!synced || !active || fenced.aborted) throw new Error('Listing Q&A unavailable');
        }
        let releaseTurnHold!: () => void;
        const turnHold = new Promise<void>(resolve => { releaseTurnHold = resolve; });
        if (marketplaceOwner?.checkpointWriter) activeTurnHold = turnHold;
        let response: Awaited<ReturnType<Stream>>;
        try {
          response = await deps.stream(expected, active, question, locale, fenced);
        } catch {
          releaseTurnHold();
          if (activeTurnHold === turnHold) activeTurnHold = undefined;
          throw new Error('Listing Q&A unavailable');
        }
        if (fenced.aborted || !journalPermitsReadback() || request !== publication || !currentGrant(expected, grant)) {
          if ('body' in response) void response.body.cancel().catch(() => undefined);
          releaseTurnHold();
          if (activeTurnHold === turnHold) activeTurnHold = undefined;
          throw new Error('Listing Q&A unavailable');
        }
        if (!('body' in response) || !marketplaceOwner?.checkpointWriter) {
          releaseTurnHold();
          if (activeTurnHold === turnHold) activeTurnHold = undefined;
          return response;
        }
        const reader = response.body.getReader();
        let released = false;
        const finishHold = () => {
          if (released) return;
          released = true;
          releaseTurnHold();
          if (activeTurnHold === turnHold) activeTurnHold = undefined;
        };
        const wrappedBody = new ReadableStream<Uint8Array>({
          async pull(controller) {
            try {
              const { done, value } = await reader.read();
              if (done) {
                reader.releaseLock();
                finishHold();
                controller.close();
                return;
              }
              controller.enqueue(value);
            } catch (err) {
              try { reader.releaseLock(); } catch { /* Already released. */ }
              finishHold();
              throw err;
            }
          },
          async cancel(reason) {
            finishHold();
            try { await reader.cancel(reason); } finally {
              try { reader.releaseLock(); } catch { /* Already released. */ }
            }
          },
        });
        return { ...response, body: wrappedBody };
      },
    };
  }

  function stillStarting(expected: Origin, advanceClock = true) {
    return !stopped && eligibleToStart(expected) && time(advanceClock) !== undefined;
  }

  function capable() {
    return !!win && httpsOrigin(api) && httpsOrigin(market) && typeof win.fetch === 'function'
      && typeof deps.revalidate === 'function' && typeof deps.isCurrent === 'function'
      && typeof deps.stream === 'function' && typeof deps.abandon === 'function' && typeof deps.subscribe === 'function';
  }

  function remember(next: ListingDiscovery) {
    try {
      if (win!.sessionStorage.getItem(LISTING_TAB_FENCE) !== fenceRaw) return false;
      const raw = encodeListingDiscovery(next);
      win!.sessionStorage.setItem(LISTING_TAB_FENCE, raw);
      if (win!.sessionStorage.getItem(LISTING_TAB_FENCE) !== raw) return false;
      fenceRaw = raw;
      discovery = next;
      return true;
    } catch { return false; }
  }

  function rememberDeadline() {
    return !discovery || deadline === discovery.expiresAt || remember({ ...discovery, expiresAt: deadline });
  }

  function canRestore(expected: Origin, scope: ListingScope) {
    try { return bindingIsCurrent(expected) && deps.canRestore?.(expected, scope) === true; }
    catch { return false; }
  }

  function returnUnresolved() {
    return !!proposedReturn || (!!returnRecord && returnRecord.phase !== 'canceled');
  }

  function readReturnRaw() {
    try {
      const raw = win!.sessionStorage.getItem(LISTING_RETURN_JOURNAL);
      if (win!.sessionStorage.getItem(LISTING_TAB_FENCE) === (fenceRaw ?? null)) return raw;
    } catch { /* An inaccessible tab or journal is unresolved. */ }
  }

  function journalCurrent(raw = returnRaw) {
    return readReturnRaw() === raw;
  }

  function loadReturn() {
    if (journalLoaded) return journalCurrent();
    if (!discovery) return false;
    try {
      if (win!.sessionStorage.getItem(LISTING_TAB_FENCE) !== fenceRaw) return false;
      const loaded = loadListingReturnJournal(win!.sessionStorage, discovery, true);
      if (loaded.status === 'unavailable') return false;
      if (loaded.status === 'found') {
        acceptReturn(loaded.raw, loaded.record);
        returnWithdrawn = returnUnresolved();
      }
      journalLoaded = true;
      return true;
    } catch { return false; }
  }

  function journalPermitsReadback() {
    return returnAuthority === undefined || (!returnUnresolved() && journalCurrent());
  }

  function acceptReturn(raw: string, record: ListingReturnJournal) {
    returnRaw = raw;
    returnRecord = record;
    journalLoaded = true;
    if (record.phase === 'prepared' || (record.phase === 'canceled' && record.prepared)) {
      minimumRevision = Math.max(minimumRevision, record.operation.revision);
    }
  }

  function saveReturn(expected: Origin, record: ListingReturnJournal) {
    if (!discovery || proposedReturn || !journalCurrent()) return false;
    const raw = saveListingReturnJournal(win!.sessionStorage, { ...discovery, expiresAt: deadline }, returnRaw, record,
      value => { proposedReturn = { raw: value, record }; });
    if (raw && journalCurrent(raw)) {
      acceptReturn(raw, record);
      proposedReturn = undefined;
      return true;
    }
    const proposal = proposedReturn;
    if (proposal) {
      publishReturnHold(expected, cancelingReturn);
      // One local readback attempt after this write unwinds. Any remaining hold can be retried explicitly.
      queueMicrotask(() => { if (proposedReturn === proposal) void cancelReturn(expected, true); });
    }
    return false;
  }

  function returnAllowed(expected: Origin, record: Pick<ListingReturnJournal, 'scope' | 'operation'>, action: 'prepare' | 'cancel') {
    const current = () => {
      if (stopped || origin !== expected || !isVisible() || !bindingIsCurrent(expected)) return false;
      const raw = readReturnRaw();
      return raw !== undefined && (raw === returnRaw || raw === proposedReturn?.raw);
    };
    if (!current() || !canRestore(expected, record.scope)) return false;
    try {
      const result = returnAuthority?.(expected, record.scope, action, record.operation);
      if (result === 'revoked') retireReturn();
      return result === 'active' && current();
    } catch { return false; }
  }

  function reconcileReturnWrite() {
    const proposal = proposedReturn;
    if (!proposal || !discovery) return false;
    const raw = readReturnRaw();
    if (raw !== returnRaw) {
      if (raw !== proposal.raw) return false;
      const record = readListingReturnJournal(raw, discovery, true);
      if (!record) return false;
      acceptReturn(raw, record);
    }
    proposedReturn = undefined;
    return true;
  }

  function retireReturnJournal() {
    if (returnRecord) invalidatedLaunches.add(returnRecord);
    try {
      const raw = readReturnRaw();
      if (discovery && typeof raw === 'string' && (raw === returnRaw || raw === proposedReturn?.raw)
        && retireListingReturnJournal(win!.sessionStorage, discovery, raw)) {
        returnRaw = null;
        returnRecord = undefined;
        proposedReturn = undefined;
      }
    } catch { /* An inaccessible journal remains unresolved. */ }
  }

  function retireReturn() {
    retireReturnJournal();
    stop();
  }

  function publishReturnHold(expected: Origin, canceling = false) {
    const record = proposedReturn?.record ?? returnRecord;
    if (!stopped && record && returnUnresolved() && origin === expected && isVisible() && bindingIsCurrent(expected)) {
      if (view.returnHold?.canceling === canceling && heldOrigin === expected && heldRecord === record) return;
      heldOrigin = expected;
      heldRecord = record;
      publish({ closed: true, returnHold: {
        listingId: expected.listingId, destination: expected.destination, canceling,
        cancel: () => { if ((proposedReturn?.record ?? returnRecord) === record) void cancelReturn(expected); },
      } });
    }
  }

  function exactReturnSelection(expected: Origin, grant: ListingInitialGrant, intent: ListingReturnIntent) {
    const current = currentGrant(expected, grant);
    if (!current || !key || !scopeMatches(intent.scope, current.scope)) return false;
    const opened = openCheckpoint({
      scope: current.scope, storage: win!.sessionStorage, authorization: () => current,
      authorizationTime() {
        const now = time();
        return now !== undefined && now < deadline ? now : undefined;
      },
    }, 'restore', current.credential, key);
    if (opened.status !== 'ready') return false;
    try {
      const read = opened.checkpoint.read();
      return read.status === 'active' && read.snapshot.kind === 'listing' && read.snapshot.accountId === null
        && read.snapshot.revision === intent.revision
        && Boolean(selectedListingQuestion(read.snapshot, intent.selection));
    } finally { opened.checkpoint.release(); }
  }

  function prepareReturn(admission: ListingAdmission, intent: ListingReturnIntent, entry: ListingReturnEntry, launch: Launch) {
    const expected = origin;
    const grant = decision;
    const publication = request;
    if (!expected || !grant || !discovery || view.admission !== admission || returnUnresolved()
      || !exactReturnSelection(expected, grant, intent)) return false;
    const operation = {
      flowId: grant.scope.flowId, listingId: expected.listingId, destination: expected.destination,
      requestId: win!.crypto.randomUUID(), previousAttemptId: returnRecord?.phase === 'canceled' ? returnRecord.receipt.attemptId : null,
      entry, revision: intent.revision, selection: { ...intent.selection },
    };
    if (!validListingReturnOperation(operation) || operation.requestId === returnRecord?.operation.requestId) return false;
    const record = { version: 1, scope: grant.scope, startedAt: grant.startedAt, expiresAt: deadline,
      operation, phase: 'pending' } as const;
    if (!returnAllowed(expected, record, 'prepare')) return false;
    if (!saveReturn(expected, record)) return false;
    if (request !== publication || returnRequest || !returnAllowed(expected, record, 'prepare')) {
      publishReturnHold(expected);
      return true;
    }
    const controller = new AbortController();
    returnRequest = controller;
    publishReturnHold(expected);
    // A refused departure is canceled visibly instead of waiting forever; the customer can then sign in again.
    let refused = false;
    const acknowledge = async () => {
      const writer = marketplaceOwner?.checkpointWriter;
      let pendingRecord: Extract<ListingReturnJournal, { phase: 'pending' }> = record;
      const live = () => returnRequest === controller && !controller.signal.aborted && returnRecord === pendingRecord;
      try {
        if (writer) {
          if (!key) return;
          const synced = await enqueueAnonymousEditSync(expected, grant, key, publication, operation.revision, controller.signal);
          if (!synced || !live() || lastAcknowledgedRevision < operation.revision) return;
          // Hold the writer before the reservation exists: an acquisition after prepare would cancel it.
          if (writer.establishNavigationWriter
            && !await writer.establishNavigationWriter(expected, grant, operation.revision, controller.signal)) {
            refused = live();
            return;
          }
          if (!live()) return;
        }
        let receipt: ListingReturnReceipt | undefined;
        for (let replacements = 0; ; replacements++) {
          receipt = await listingReturnRequest(win!.fetch.bind(win), api, 'prepare', pendingRecord.operation, pendingRecord,
            grant.credential, controller.signal, { monotonicNow, authorizationTime: () => time() });
          const now = time();
          if (!live() || !receipt || now === undefined || now >= receipt.expiresAt
            || !returnAllowed(expected, pendingRecord, 'prepare') || !exactReturnSelection(expected, grant, intent)) return;
          if (!writer) break;
          const acceptedNavigation = await writer.deliverAcceptedNavigation(
            expected, pendingRecord, grant.credential, pendingRecord.operation, receipt, controller.signal,
          );
          if (!live()) return;
          if (acceptedNavigation === true) break;
          if (acceptedNavigation !== 'replace' || replacements >= MAX_NAVIGATION_REPLACEMENTS) {
            refused = true;
            return;
          }
          // The server canceled this reservation when the writer was taken again. Record that, then a replacement
          // that names it, before anything is sent: a cancellation in between always targets the newest request.
          const canceledRecord = { ...pendingRecord, phase: 'canceled', receipt, prepared: false } as const;
          if (!saveReturn(expected, canceledRecord)) return;
          const replacementOperation = {
            ...pendingRecord.operation, requestId: win!.crypto.randomUUID(), previousAttemptId: receipt.attemptId,
          };
          const replacement = { version: 1, scope: pendingRecord.scope, startedAt: pendingRecord.startedAt,
            expiresAt: Math.min(pendingRecord.expiresAt, deadline), operation: replacementOperation, phase: 'pending' } as const;
          if (!validListingReturnOperation(replacementOperation) || !saveReturn(expected, replacement)) {
            // Only the canceled reservation is recorded: reopen the document so the customer can start again.
            if (returnRequest === controller && returnRecord === canceledRecord) {
              notStartedRequestId = canceledRecord.operation.requestId;
              void restoreAfterReturn(expected);
            }
            return;
          }
          pendingRecord = replacement;
          publishReturnHold(expected);
        }
        const prepared = { ...pendingRecord, phase: 'prepared', receipt } as const;
        if (!saveReturn(expected, prepared)) return;
        publishReturnHold(expected);
        const preparedRaw = returnRaw;
        const current = () => !documentRetired && !invalidatedLaunches.has(prepared) && journalCurrent(preparedRaw);
        if (returnRequest !== controller || controller.signal.aborted || !current()) return;
        const launchTime = time();
        if (launchTime === undefined || launchTime >= receipt.expiresAt || launchTime >= deadline
          || !returnAllowed(expected, prepared, 'prepare') || controller.signal.aborted
          || !exactReturnSelection(expected, grant, intent) || !current()) return;
        const commitTime = time();
        if (commitTime !== undefined && commitTime < receipt.expiresAt && commitTime < deadline
          && returnRequest === controller && !controller.signal.aborted) launch(receipt, current);
      } catch { /* The same operation remains available for cancellation. */ }
      finally {
        if (returnRequest === controller) {
          returnRequest = undefined;
          if (refused) {
            notStartedRequestId = pendingRecord.operation.requestId;
            void cancelReturn(expected);
          }
        }
      }
    };
    void acknowledge();
    return true;
  }

  async function cancelReturn(expected: Origin, recoverOnly = false) {
    let record = proposedReturn?.record ?? returnRecord;
    if (origin !== expected || !record || !returnUnresolved() || cancelingReturn) return;
    if (returnRecord) invalidatedLaunches.add(returnRecord);
    interruptReturn();
    const clock = deps.clock;
    if (!clock || !returnAllowed(expected, record, 'cancel')) {
      publishReturnHold(expected);
      return;
    }
    withdraw();
    const controller = new AbortController();
    returnRequest = controller;
    cancelingReturn = true;
    publishReturnHold(expected, true);
    try {
      if (time() === undefined && !await clock.refresh(controller.signal)) return;
      if (returnRequest !== controller || !returnAllowed(expected, record, 'cancel')) return;
      if ((clock.lowerBound?.() ?? -Infinity) >= deadline) return retireReturn();

      if (marketplaceOwner && returnWithdrawn) {
        const { scope, operation } = record;
        const started = monotonicNow();
        if (!Number.isFinite(started) || started < 0) return;
        const resolution = await boundedRequest(
          signal => marketplaceOwner.resolveNavigation(expected, scope, operation, signal), controller.signal,
        );
        const elapsed = monotonicNow() - started;
        if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed >= requestTimeout) return;
        if (returnRequest !== controller || !returnAllowed(expected, record, 'cancel')) return;
        if ((clock.lowerBound?.() ?? -Infinity) >= deadline) return retireReturn();
        if (resolution !== 'applied' && resolution !== 'stale' && resolution !== 'never-sent') return;
        if (time() === undefined && !await clock.refresh(controller.signal)) return;
      }
      const before = time();
      if (returnRequest !== controller || !returnAllowed(expected, record, 'cancel')) return;
      if ((clock.lowerBound?.() ?? -Infinity) >= deadline) return retireReturn();
      if (before === undefined || before >= deadline) return;
      if (proposedReturn) {
        if (!reconcileReturnWrite()) return;
        record = returnRecord;
        if (!record || record.phase === 'canceled') return await restoreAfterReturn(expected);
        if (recoverOnly) return;
      }
      if (record.phase === 'canceled') return;
      const credential = readRestoreCredential(win!.sessionStorage, record.scope);
      if (credential.status !== 'found' || returnRequest !== controller || !returnAllowed(expected, record, 'cancel')) return;
      const receipt = await listingReturnRequest(win!.fetch.bind(win), api, 'cancel', record.operation,
        record, credential.credential, controller.signal, {
          monotonicNow, authorizationTime: () => time(), liveCutoff: Math.min(deadline, record.expiresAt),
          preparedReceipt: record.phase === 'prepared' ? record.receipt : undefined,
        });
      const now = time();
      if (returnRequest !== controller || controller.signal.aborted || returnRecord !== record || !receipt
        || now === undefined || now >= deadline || !returnAllowed(expected, record, 'cancel')
        || !saveReturn(expected, { ...record, phase: 'canceled', receipt, prepared: record.phase === 'prepared' })) return;
      await restoreAfterReturn(expected);
    } catch { /* The same operation remains available for cancellation retry. */ }
    finally {
      if (returnRequest === controller) {
        returnRequest = undefined;
        cancelingReturn = false;
        publishReturnHold(expected);
      }
    }
  }

  async function restoreAfterReturn(expected: Origin) {
    returnRequest = undefined;
    cancelingReturn = false;
    returnWithdrawn = false;
    // Reopen using a fresh restore decision for the original credential, including the committed floor.
    readbackFailed();
    restoringDocument = true;
    publish(CLOSED);
    if (discovery) await restore(expected, discovery);
  }

  function readbackFailed() {
    withdraw();
    if (deps.clock && sealed) {
      key?.fill(0);
      key = undefined;
      issued = undefined;
    }
  }

  async function restore(expected: Origin, fence: ListingDiscovery) {
    if (!deps.restore || !isVisible() || origin !== expected || !canRestore(expected, fence.scope) || !win || !journalPermitsReadback()) return;
    const controller = new AbortController();
    request = controller;
    let material: Uint8Array | undefined;
    try {
      const storage = win.sessionStorage;
      if (storage.getItem(LISTING_TAB_FENCE) !== fenceRaw) return;
      const candidate = readRestoreCredential(storage, fence.scope);
      if (candidate.status !== 'found') return;
      const result = await deps.restore(expected, { ...fence, expiresAt: deadline }, candidate.credential, controller.signal);
      if (!result) return;
      material = result.key;
      const grant = result.grant;
      if (request !== controller || controller.signal.aborted || stopped || !isVisible() || !canRestore(expected, fence.scope)
        || storage.getItem(LISTING_TAB_FENCE) !== fenceRaw || !journalPermitsReadback() || grant.status !== 'active' || grant.accountId !== null
        || !scopeMatches(grant.scope, fence.scope) || grant.sessionGeneration !== fence.scope.generation
        || grant.credential !== candidate.credential || grant.startedAt !== fence.startedAt
        || !Number.isSafeInteger(grant.expiresAt) || grant.expiresAt <= grant.startedAt || grant.expiresAt > deadline
        || !Number.isSafeInteger(grant.minimumRevision) || grant.minimumRevision < minimumRevision) return;
      deadline = grant.expiresAt;
      const now = time();
      if (now === undefined || now < grant.startedAt || now >= deadline) return;
      // A restored grant's floor is only a floor: it acknowledges no edit of this tab's. `lastAcknowledgedRevision` rises
      // only on the writer's acknowledgement of this tab's own edit (deliverAcceptedEdit), never on a revision number.
      minimumRevision = grant.minimumRevision;
      if (!rememberDeadline()) return;
      decision = grant;
      const admission = admissionFor(expected, grant, material);
      const opened = openCheckpoint(admission.options, 'restore', grant.credential, material);
      if (opened.status !== 'ready') return;
      try {
        const checked = opened.checkpoint.read();
        if (checked.status !== 'active' || checked.snapshot.kind !== 'listing' || checked.snapshot.accountId !== null
          || checked.snapshot.revision < 1 || !currentGrant(expected, grant)) return;
      } finally {
        opened.checkpoint.release();
      }
      issued = grant;
      key = material;
      material = undefined;
      scheduleExpiry(grant, now);
      engagedDestination = expected.destination;
      publish({ admission });
      if (key && marketplaceOwner?.checkpointWriter?.hasLivePendingWork?.(grant.scope.flowId)) {
        void enqueueAnonymousEditSync(expected, grant, key, controller);
      }
    } catch { /* Missing, crossed and unresolved restores withhold the checkpoint. */ }
    finally {
      material?.fill(0);
      if (request === controller && !issued) readbackFailed();
    }
  }

  function resume(expected: Origin, renewClockRetry = false) {
    if (stopped || confirmedCutoff || !isVisible() || !bindingIsCurrent(expected)) return;
    if (renewClockRetry) sealedClockRetryUsed = false;
    if (returnUnresolved()) publishReturnHold(expected, cancelingReturn);
    if (returnAuthority !== undefined && discovery && !proposedReturn && !loadReturn()) return;
    if (returnUnresolved()) {
      publishReturnHold(expected, cancelingReturn);
      if (!returnRequest) return cancelReturn(expected);
      return;
    }
    if (issued && key) return revalidate(expected);
    if (discovery) return restore(expected, discovery);
  }

  async function revalidate(expected: Origin) {
    const grant = issued;
    if (stopped || !grant || !key || !isVisible() || !bindingIsCurrent(expected)) return;
    const controller = new AbortController();
    request = controller;
    try {
      const authorized = await authorize(expected, grant, controller);
      if (request !== controller) return;
      if (!bindingIsCurrent(expected)) return stop();
      if (!isVisible()) return suspend();
      if (!sealed) {
        if (!authorized || !stillStarting(expected) || !key || !entry) return stop(true);
        const admission = admissionFor(expected, grant, key);
        const created = openCheckpoint({ ...admission.options, storage: win!.sessionStorage }, 'start', admission.credential, key);
        if (created.status !== 'ready') return stop(true);
        let initialRevision = 0;
        try {
          const saved = created.checkpoint.accept({ type: 'edit-question', question: entry.question });
          if (saved.status !== 'accepted' || saved.snapshot.revision < 1 || !currentGrant(expected, grant)
            || !selector || !remember({ admission: selector, scope: grant.scope, startedAt: grant.startedAt, expiresAt: deadline })) {
            return stop(true);
          }
          initialRevision = saved.snapshot.revision;
        } finally {
          created.checkpoint.release();
        }
        if (marketplaceOwner?.checkpointWriter) {
          const acceptedRevision = await marketplaceOwner.checkpointWriter.deliverAcceptedEdit(
            expected, grant, initialRevision, true, undefined, controller.signal,
          );
          if (request !== controller || controller.signal.aborted) return;
          if (!bindingIsCurrent(expected)) return stop();
          if (!isVisible()) return suspend();
          if (acceptedRevision !== initialRevision || !currentGrant(expected, grant)) {
            try {
              clearRetiredCheckpoint({
                scope: grant.scope,
                storage: win!.sessionStorage,
                authorization: () => ({ status: 'revoked' }),
              }, grant.credential);
            } catch { /* Boot cleanup owns any remaining sealed copy. */ }
            return stop(true);
          }
          lastAcknowledgedRevision = Math.max(lastAcknowledgedRevision, acceptedRevision);
          minimumRevision = Math.max(minimumRevision, acceptedRevision);
          decision = Object.freeze({ ...grant, expiresAt: deadline, minimumRevision });
        }
        sealed = true;
        engagedDestination = expected.destination;
        entry = undefined;
      } else if (authorized && key && marketplaceOwner?.checkpointWriter) {
        void enqueueAnonymousEditSync(expected, grant, key, controller);
      }
      if (authorized && key) publish({ admission: admissionFor(expected, grant, key) });
      else readbackFailed();
    } catch {
      if (request === controller) {
        if (!bindingIsCurrent(expected)) return stop();
        if (!isVisible()) return suspend();
        if (sealed) readbackFailed();
        else stop(true);
      }
    }
  }

  function pauseClockSample() {
    samplingClock = false;
    if (clockRetry === 'used') return stop(true);
    clockRetry = 'pending';
    suspend();
  }

  async function start(expected: Origin) {
    try {
      watch(expected);
      if (!watchAuthority()) return stop();
      publishEntry();
      await deliver(expected);
    } catch { stop(true); }
  }

  async function deliver(expected: Origin) {
    try {
      if (stopped || !eligibleToStart(expected) || !win) return stop(true);
      if (deps.clock) {
        if (!isVisible()) return pauseClockSample();
        const controller = new AbortController();
        samplingClock = true;
        request = controller;
        const ready = await deps.clock.refresh(controller.signal).catch(() => false);
        if (request !== controller || stopped) return;
        if (!isVisible()) return pauseClockSample();
        samplingClock = false;
        if (!ready) return stop(true);
        request = undefined;
      }
      if (!stillStarting(expected)) return stop(true);

      const fetcher = win.fetch.bind(win);
      const tabStorage = win.sessionStorage;
      const sharedStorage = win.localStorage;
      // Only a definitive refusal before a grant can release this tab's unsealed input.
      const refused = () => {
        if (marketplaceOwner && entry && !stopped && !issued && !sealed) entry = { ...entry, refused: true };
      };
      const delivered = await win.navigator.locks.request(VISIT_FENCE, async () => {
        if (!stillStarting(expected) || tabStorage.getItem(LISTING_TAB_FENCE) !== null) return;
        // Hold the origin-wide lock until Set-Cookie processing and this admission have settled.
        const pending = sharedStorage.getItem(VISIT_FENCE);
        if (pending !== null) {
          if (pending !== 'pending' || !deps.abandonBootstrap) return;
          // Abandon alone can refuse when the lost response never set a cookie. Bootstrap only
          // for cleanup, then retire that visit before allowing any checkpoint on a fresh visit.
          if (!await bootstrapListingVisit(fetcher, api) || !stillStarting(expected)
            || await deps.abandonBootstrap(expected) !== true || !stillStarting(expected)) return;
        }
        sharedStorage.setItem(VISIT_FENCE, 'pending');
        let acknowledged = false;
        try {
          if (!await bootstrapListingVisit(fetcher, api, refused) || !bindingIsCurrent(expected)
            || (marketplaceOwner ? stopped || !eligibleToStart(expected) : stopped && !entry)) return;
          sharedStorage.removeItem(VISIT_FENCE);
          acknowledged = true;
        } finally {
          if (!acknowledged) {
            if (await deps.abandonBootstrap?.(expected) === true) sharedStorage.removeItem(VISIT_FENCE);
          }
        }
        if (!stillStarting(expected) || !journalPermitsReadback()) return;

        // The original lock-held action can finish while hidden. Only the selector goes over the wire.
        const candidate = Object.freeze({
          admissionId: win.crypto.randomUUID(), listingId: expected.listingId, destination: expected.destination,
        });
        // A non-bearer selector lets a trusted owner discover the exact old action after reload.
        const raw = JSON.stringify(candidate);
        tabStorage.setItem(LISTING_TAB_FENCE, raw);
        fenceRaw = raw;
        selector = candidate;
        delivering = true;
        try {
          return await deliverListingCheckpoint(fetcher, api, candidate, refused);
        } finally {
          delivering = false;
          if (stopped) abandon();
        }
      });
      if (!delivered) return stop(true);
      if (stopped || !bindingIsCurrent(expected)) {
        delivered.key.fill(0);
        return stop(true);
      }
      ({ key, grant: issued } = delivered);
      deadline = issued.expiresAt;
      const now = time();
      if (now !== undefined && ((!deps.clock && now < issued.startedAt) || now >= deadline)) return stop(true);
      if (!deps.clock && now === undefined) return stop(true);
      await revalidate(expected);
    } catch {
      stop(true);
    }
  }

  function observeRoute() {
    if (win?.location.pathname !== initialPath) bootPathCurrent = false;
    if (!origin) return;
    if (stopped) {
      if (entry && !bindingIsCurrent(origin)) stop();
      return;
    }
    if (recoverSealed && sealed) {
      // The routed owner publishes after committing its route and resource lease.
      if (marketplaceOwner) return;
      if (useAuthStore.getState().isAuthenticated) return stop();
      const outside = !bindingIsCurrent(origin);
      if (outsideListing !== outside) {
        outsideListing = outside;
        if (outside) return suspend();
        void resume(origin);
      }
    } else if (!bindingIsCurrent(origin)) stop();
  }

  function invalidate(expected: Origin) {
    if (origin !== expected) return;
    if (stopped) {
      if (entry && !eligibleToStart(expected)) stop();
      return;
    }
    if (confirmedCutoff) return retireReturn();
    if (recoverSealed && sealed) {
      if (useAuthStore.getState().isAuthenticated) return stop();
      suspend();
      if (expected.authOwner !== authSessionOwner()) {
        if (!marketplaceOwner && !returnUnresolved()) return stop();
        // The old watch cannot publish for the new owner, even if its cleanup is delayed.
        origin = expected = Object.freeze({ ...expected, authOwner: authSessionOwner() });
        readbackFailed();
        unwatchAuthority();
        stopWatching?.();
        watch(expected);
        outsideListing = !bindingIsCurrent(expected);
        if (!watchAuthority()) return stop();
      }
    } else {
      if (!bindingIsCurrent(expected)) return stop();
      if (!sealed) return stop(true);
      suspend();
    }
    if (authority?.unsubscribe) void resume(expected, true);
  }

  function releaseAuthority(unsubscribe?: () => void) {
    try { unsubscribe?.(); } catch { /* Local authority is already withdrawn. */ }
  }

  function unwatchAuthority() {
    const unsubscribe = authority?.unsubscribe;
    authority = undefined;
    releaseAuthority(unsubscribe);
  }

  function watchAuthority() {
    if (authority) return !!authority.unsubscribe;
    // Install the identity first so synchronous notifications and stale callbacks can be fenced.
    const watcher: AuthorityWatch = {};
    authority = watcher;
    try {
      const unsubscribe = deps.subscribe(() => {
        if (authority !== watcher) return;
        if (origin) invalidate(origin);
        else if (watcher.unsubscribe) publish({});
      });
      if (typeof unsubscribe === 'function') {
        if (authority === watcher) {
          watcher.unsubscribe = unsubscribe;
          return true;
        }
        releaseAuthority(unsubscribe);
      }
    } catch { /* The authority owner is unavailable. */ }
    return false;
  }

  function watch(expected: Origin) {
    const visibility = () => {
      if (origin !== expected) return;
      if (!bindingIsCurrent(expected)) return recoverSealed && sealed && !stopped ? suspend() : stop();
      if (hasLiveReader() && (observePublishedCutoff() || confirmedCutoff)) return;
      if (!isVisible()) return samplingClock && !stopped ? pauseClockSample() : suspend();
      if (entry) {
        if (!eligibleToStart(expected)) return stop();
        publishEntry();
      }
      if (clockRetry === 'pending' && !stopped && isVisible()) {
        clockRetry = 'used';
        return void deliver(expected);
      }
      if (!request || returnUnresolved()) void resume(expected, true);
    };
    const stopAuth = marketplaceOwner ? undefined : useAuthStore.subscribe(observeRoute);
    const stopOwner = marketplaceOwner ? undefined : subscribeAuthSessionOwner(() => {
      if (origin === expected && authSessionOwner() !== expected.authOwner) invalidate(expected);
    });
    const focus = (event: Event) => {
      if (event.target !== win || origin !== expected) return;
      if (returnRequest && !marketplaceOwner) return;
      if (hasLiveReader() && bindingIsCurrent(expected)
        && (observePublishedCutoff() || confirmedCutoff || (time(false) ?? -Infinity) >= deadline)) return;
      if (sealed && (deps.clock || !request || decision)) invalidate(expected);
      else observeRoute();
    };
    const pageshow = (event: PageTransitionEvent) => { if (event.persisted) retire(); };
    win!.addEventListener('focus', focus, true);
    win!.addEventListener('pageshow', pageshow, true);
    win!.addEventListener('pagehide', retire, true);
    if (!marketplaceOwner) win!.addEventListener('popstate', observeRoute, true);
    document.addEventListener('visibilitychange', visibility, true);
    stopWatching = () => {
      stopAuth?.();
      stopOwner?.();
      win!.removeEventListener('focus', focus, true);
      win!.removeEventListener('pageshow', pageshow, true);
      win!.removeEventListener('pagehide', retire, true);
      win!.removeEventListener('popstate', observeRoute, true);
      document.removeEventListener('visibilitychange', visibility, true);
    };
  }

  function retire() {
    documentRetired = true;
    stop();
  }

  function validResource(resource: Resource) {
    return resource.listingId.length === 36 && canonicalUUID.test(resource.listingId)
      && !!resource.destination && !/[?#]/.test(resource.destination)
      && validateListingRedirect(resource.destination) === resource.destination
      && !LISTING_UUID.test(resource.destination.slice('/listings/'.length))
      && !resource.destination.toLowerCase().endsWith('.md');
  }

  function observeResource(resource: Resource) {
    observeRoute();
    if (origin && (origin.listingId !== resource.listingId || origin.destination !== resource.destination)) {
      if (marketplaceOwner && sealed) return suspend();
      return stop();
    }
    const bootListing = bootPathCurrent && initialPath === resource.destination;
    if (origin || stopped || !deps.restore || !capable() || (!bootListing && !recoverSealed) || !validResource(resource)) return;
    const expected = Object.freeze({ ...resource, document, authOwner: recoverSealed ? authSessionOwner() : initialOwner });
    if (!bindingIsCurrent(expected)) return;
    try {
      const raw = win!.sessionStorage.getItem(LISTING_TAB_FENCE);
      const found = readListingDiscovery(raw);
      if (!raw || !found || found.scope.resourceId !== resource.listingId || found.scope.destination !== resource.destination) return;
      origin = expected;
      discovery = found;
      fenceRaw = raw;
      deadline = found.expiresAt;
      restoringDocument = true;
      sealed = true;
      watch(expected);
      if (!watchAuthority()) return stop();
      publish(CLOSED);
      void resume(expected);
    } catch { stop(); }
  }

  function canEdit(resource: Resource) {
    if (stopped || sealed || (authority && !authority.unsubscribe) || !isVisible() || !validResource(resource)
      || (origin && (origin.listingId !== resource.listingId || origin.destination !== resource.destination))) return false;
    if (!capable() || typeof win!.navigator.locks?.request !== 'function' || typeof win!.crypto?.randomUUID !== 'function') return false;
    try {
      if (!origin && deps.restore && (win!.sessionStorage.getItem(LISTING_TAB_FENCE) !== null
        || win!.sessionStorage.getItem(LISTING_RETURN_JOURNAL) !== null)) return false;
    } catch { return false; }
    const expected = origin ?? { ...resource, document, authOwner: authSessionOwner() };
    return deps.clock ? eligibleToStart(expected) : stillStarting(expected, false);
  }

  const provider: ListingAdmissionProvider = {
    subscribe(listener) {
      listeners.add(listener);
      if (!origin && !stopped && !authority && capable()) {
        watchAuthority();
        // Recheck eligibility after attaching, including changes since the last render.
        publish({});
      }
      return () => {
        listeners.delete(listener);
        if (!listeners.size && !origin) unwatchAuthority();
      };
    },
    snapshot: () => view,
    canEdit,
    entryCurrent(resource, question) {
      const shown = view.entry;
      if (shown && shown === entry && shown.listingId === resource.listingId && shown.destination === resource.destination
        && shown.question === question && origin && isVisible() && eligibleToStart(origin)) return true;
      // Republish what may be shown now; a stale entry is withdrawn from every reader.
      if (view.entry) publishEntry();
      return false;
    },
    observeRoute,
    observeResource,
    bindResource: marketplaceOwner?.bindResource,
    dispose: retire,
    engagedDestination: () => engagedDestination,
    navigateReturn: returnAuthority ? (admission, intent, entry, launch) => {
      try { return prepareReturn(admission, intent, entry, launch); } catch { return false; }
    } : returnAuthority,
    edit(resource, question) {
      observeRoute();
      if ((!origin && !question) || !canEdit(resource)) return;
      const starting = !origin;
      origin ??= Object.freeze({ ...resource, document, authOwner: authSessionOwner() });
      entry = { ...resource, question, pending: true };
      if (starting) void start(origin);
      else publishEntry();
    },
  };
  providers.set(document, provider);
  return provider;
}
