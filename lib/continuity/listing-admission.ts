'use client';

import { createContext } from 'react';
import { authSessionOwner, subscribeAuthSessionOwner } from '@/lib/auth-session-owner';
import { LISTING_UUID } from '@/lib/listing-http-status';
import { validateListingRedirect } from '@/lib/redirect';
import { useAuthStore } from '@/store/auth';
import { clearRetiredCheckpoint, openCheckpoint, readRestoreCredential, scopeMatches } from './checkpoint';
import { selectedListingQuestion, type ListingAdmission, type ListingReturnIntent, type ListingScope } from './listing';
import { LISTING_RETURN_JOURNAL, loadListingReturnJournal, retireListingReturnJournal, saveListingReturnJournal, type ListingReturnJournal } from './listing-return-journal';
import { encodeListingDiscovery, LISTING_TAB_FENCE, readListingDiscovery, type ListingDiscovery } from './listing-admission-discovery';
import { bootstrapListingVisit, canonicalUUID, deliverListingCheckpoint, httpsOrigin, listingReturnRequest, readListingCheckpoint,
  readListingClock, streamListingQuestion, validListingReturnOperation, type ListingReturnEntry,
  type ListingAdmissionSelector, type ListingInitialGrant, type ListingReadbackFence, type ListingReturnReceipt } from './listing-admission-http';
import { createListingServerClock, type ListingClockBounds } from './listing-server-clock';
import { listingNavigationEvent, type ListingCheckpointWriter, type ListingNavigationLookup, type ListingSeal } from './listing-checkpoint-writer';

export type ListingAdmissionResource = Pick<ListingAdmissionSelector, 'listingId' | 'destination'>;
type Resource = ListingAdmissionResource;
export type ListingAdmissionOrigin = Resource & Readonly<{ document: Document; authOwner: number }>;
type Origin = ListingAdmissionOrigin;
type ReturnAuthority = (origin: Origin, scope: ListingScope, action: 'prepare' | 'cancel',
  operation: ListingReturnJournal['operation']) => 'active' | 'revoked' | undefined;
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
    lowerBound?: () => number | undefined;
  };
  /** Synchronously verify freshness of a published decision before every checkpoint or stream operation. */
  isCurrent: (origin: Origin, grant: ListingInitialGrant) => boolean;
  /** Notify synchronously when owner, resource, grant or clock assurance may change. Return a cleanup function. */
  subscribe: (invalidate: () => void) => () => void;
  /** Source-mapped transport. The owner fences writer generation and revisions on the server. */
  stream: (origin: Origin, grant: ListingInitialGrant, question: Parameters<Stream>[0],
    locale: Parameters<Stream>[1], signal: AbortSignal, attemptId?: string) => ReturnType<Stream>;
  managedStream?: ListingAdmission['managedStream'];
  /** Reconcile and retire only this original action. Must work when delivery never revealed a grant. */
  abandon: (origin: Origin, selector: ListingAdmissionSelector) => Promise<void>;
  /** Notify the bootstrap cleanup owner while the shared uncertainty marker is still present. */
  abandonBootstrap?: (origin: Origin) => Promise<void>;
};

type Entry = Readonly<Resource & { question: string; pending: boolean }>;
type ReturnHold = Resource & { cancel: () => void; canceling: boolean; retryDeparture?: () => void };
type View = Readonly<{ admission?: ListingAdmission; entry?: Entry; returnHold?: ReturnHold; closed?: true }>;
type AuthorityWatch = { unsubscribe?: () => void };
export const ListingAdmissionInput = createContext<{
  canEdit: (resource: Resource) => boolean;
  edit: (resource: Resource, question: string) => void;
  observeResource: (resource: Resource) => void;
  entry?: Entry;
  returnHold?: ReturnHold;
} | null>(null);
export const ListingAdmissionResourceOwner = createContext<((resource: Resource) => () => void) | undefined>(undefined);
export type ListingAdmissionProvider = {
  subscribe: (listener: () => void) => () => void;
  snapshot: () => View;
  canEdit: (resource: Resource) => boolean;
  edit: (resource: Resource, question: string) => void;
  observeRoute: (pathname?: string | null) => void;
  observeResource: (resource: Resource) => void;
  bindResource?: (resource: Resource) => () => void;
  dispose: () => void;
  checkpointWriter?: (authOwner: number, scope: ListingScope, accountId: string | null, revision: number,
    current: () => boolean) => ListingCheckpointWriter | undefined;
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
  marketplaceOwner?: Required<Pick<ListingAdmissionProvider, 'bindResource' | 'checkpointWriter'>> & {
    resolveNavigation: (origin: Origin, scope: ListingScope, event: ListingNavigationLookup, signal: AbortSignal) => Promise<boolean>;
  };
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

  return createListingAdmissionProvider(document, {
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
      lowerBound: () => clock?.lowerBound(),
    },
    async revalidate(_origin, grant, signal) {
      return (await read('revalidate', grant, grant.credential, signal))?.grant;
    },
    async restore(_origin, fence, credential, signal) {
      const restored = await read('restore', fence, credential, signal);
      if (restored?.key) return { grant: restored.grant, key: restored.key };
    },
    stream(origin, grant, question, locale, signal, attemptId) {
      return streamListingQuestion(fetcher, apiOrigin, origin, grant, question, locale, signal,
        () => attemptId ?? win!.crypto.randomUUID());
    },
  }, enabled ? deps.returnAuthority ?? null : null, deps.marketplaceOwner);
}

export function createListingAdmissionProvider(document: Document, deps: ListingAdmissionDependencies,
  returnAuthority?: ReturnAuthority | null, marketplaceOwner?: HttpListingAdmissionDependencies['marketplaceOwner']): ListingAdmissionProvider {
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
  let minimumRevision = 0;
  let latestTime = 0;
  let clockFailed = false;
  let request: AbortController | undefined;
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
  let proposedReturnRaw: string | undefined;
  let returnRequest: AbortController | undefined;
  let cancelingReturn = false;
  let invalidatedLaunch: ListingReturnJournal | undefined;
  let departure: { record: ListingReturnJournal; writer: ListingCheckpointWriter; retry?: () => void } | undefined;
  let heldOrigin: Origin | undefined;
  let heldRecord: ListingReturnJournal | undefined;
  let documentRetired = false;
  let outsideListing = false;
  const recoverSealed = Boolean(marketplaceOwner || returnAuthority);
  let dismissedReturn: ListingReturnJournal | undefined;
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
    if (departure) departure.retry = undefined;
  }

  function suspend() {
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

  function scheduleExpiry(grant: ListingInitialGrant, now: number) {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!origin || !bindingIsCurrent(origin)) return marketplaceOwner && sealed ? suspend() : stop();
      const observed = time(false);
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
    }, Math.max(0, Math.min(deadline - now, deps.clock?.remaining() ?? Infinity)));
  }

  function currentGrant(expected: Origin, binding: ListingInitialGrant) {
    const now = time();
    if (stopped || !isVisible() || !bindingIsCurrent(expected) || now === undefined || now < binding.startedAt || now >= deadline
      || !decision || decision.credential !== binding.credential || !scopeMatches(decision.scope, binding.scope)
      || (restoringDocument && !canRestore(expected, binding.scope))) return;
    try {
      if ((returnAuthority !== undefined ? journalCurrent() : win!.sessionStorage.getItem(LISTING_TAB_FENCE) === fenceRaw)
        && deps.isCurrent(expected, decision) === true) return decision;
    } catch { /* The grant owner is unavailable. */ }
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

  function admissionFor(expected: Origin, grant: ListingInitialGrant, material: Uint8Array): ListingAdmission {
    // Capture this publication. A suspended/older object can never regain authority.
    const publication = request;
    const canceled = returnRecord?.phase === 'canceled' ? returnRecord : undefined;
    const currentCancellation = () => canceled && request === publication && returnRecord === canceled && journalCurrent();
    let writer: ListingCheckpointWriter | undefined;
    return {
      operation: 'restore',
      authOwner: expected.authOwner,
      credential: grant.credential,
      key: material,
      requirePreparedReturn: true,
      managedStream: deps.managedStream,
      checkpointWriter: marketplaceOwner ? revision => {
        writer = marketplaceOwner.checkpointWriter(expected.authOwner, grant.scope, null, revision,
          () => request === publication && !!currentGrant(expected, grant));
        return writer;
      } : undefined,
      anonymousReturn: canceled ? {
        selection() {
          if (currentCancellation() && dismissedReturn !== canceled) {
            return { scope: canceled.scope, revision: canceled.operation.revision, selection: canceled.operation.selection };
          }
        },
        dismiss() { if (currentCancellation()) dismissedReturn = canceled; },
      } : undefined,
      options: {
        scope: grant.scope,
        storage: win!.sessionStorage,
        now: () => time() ?? latestTime,
        authorizationTime() {
          const now = time();
          // Withhold checkpoint operations at the upper cutoff without inferring retirement.
          return deps.clock && now !== undefined && now >= deadline ? undefined : now;
        },
        authorization(scope, credential) {
          if (!journalPermitsReadback() || request !== publication || credential !== grant.credential || !scopeMatches(scope, grant.scope)) {
            return { status: 'unavailable' };
          }
          const current = currentGrant(expected, grant);
          if (!current) return { status: 'unavailable' };
          return restoringDocument ? { ...current, minimumRevision: Math.max(1, current.minimumRevision) } : current;
        },
      },
      async streamQuestion(question, locale, signal, revision) {
        const active = journalPermitsReadback() && request === publication && currentGrant(expected, grant);
        if (!active || signal.aborted || !publication) throw new Error('Listing Q&A unavailable');
        const attemptId = writer?.takeStream(revision);
        if (marketplaceOwner && !attemptId) throw new Error('Listing Q&A unavailable');
        const fenced = AbortSignal.any([signal, publication.signal]);
        let response: Awaited<ReturnType<Stream>>;
        try {
          response = attemptId ? await deps.stream(expected, active, question, locale, fenced, attemptId)
            : await deps.stream(expected, active, question, locale, fenced);
        } catch {
          throw new Error('Listing Q&A unavailable');
        }
        if (fenced.aborted || !journalPermitsReadback() || request !== publication || !currentGrant(expected, grant)) {
          if ('body' in response) void response.body.cancel().catch(() => undefined);
          throw new Error('Listing Q&A unavailable');
        }
        return response;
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
    return proposedReturnRaw !== undefined || (!!returnRecord && returnRecord.phase !== 'canceled');
  }

  function journalCurrent(raw = returnRaw) {
    try {
      return win!.sessionStorage.getItem(LISTING_RETURN_JOURNAL) === raw
        && win!.sessionStorage.getItem(LISTING_TAB_FENCE) === (fenceRaw ?? null);
    } catch { return false; }
  }

  function loadReturn() {
    if (journalLoaded && proposedReturnRaw === undefined) return journalCurrent();
    if (!discovery) return false;
    try {
      if (win!.sessionStorage.getItem(LISTING_TAB_FENCE) !== fenceRaw) return false;
      const loaded = loadListingReturnJournal(win!.sessionStorage, discovery, true);
      if (loaded.status === 'unavailable') return false;
      const predecessor = proposedReturnRaw === undefined ? undefined : returnRecord;
      if (proposedReturnRaw !== undefined) {
        const raw = loaded.status === 'found' ? loaded.raw : null;
        if ((raw !== returnRaw && raw !== proposedReturnRaw)
          || win!.sessionStorage.getItem(LISTING_TAB_FENCE) !== fenceRaw) return false;
        proposedReturnRaw = undefined;
        if (raw === returnRaw) {
          journalLoaded = true;
          return true;
        }
      }
      if (loaded.status === 'found') {
        // A recovered prepare receipt can identify cancellation but cannot resume departure.
        returnRaw = loaded.raw;
        returnRecord = loaded.record;
        if (returnRecord.phase === 'prepared' || (returnRecord.phase === 'canceled' && returnRecord.prepared)) {
          minimumRevision = Math.max(minimumRevision, returnRecord.operation.revision);
        }
      }
      journalLoaded = true;
      if (predecessor && returnRecord?.phase === 'canceled') acknowledgeCancellation(predecessor);
      return true;
    } catch { return false; }
  }

  function journalPermitsReadback() {
    return returnAuthority === undefined || (!returnUnresolved() && journalCurrent());
  }

  function saveReturn(record: ListingReturnJournal) {
    if (!discovery || proposedReturnRaw !== undefined || !journalCurrent()) return false;
    try {
      const raw = saveListingReturnJournal(win!.sessionStorage, { ...discovery, expiresAt: deadline }, returnRaw, record,
        proposed => { proposedReturnRaw = proposed; });
      if (!raw || !journalCurrent(raw)) return false;
      proposedReturnRaw = undefined;
      returnRaw = raw;
      returnRecord = record;
      journalLoaded = true;
      return true;
    } catch { return false; }
  }

  function returnAllowed(expected: Origin, record: Pick<ListingReturnJournal, 'scope' | 'operation'>, action: 'prepare' | 'cancel') {
    if (stopped || origin !== expected || !isVisible() || !bindingIsCurrent(expected) || !journalCurrent()
      || (action === 'prepare' && !canRestore(expected, record.scope))) return false;
    try {
      const result = returnAuthority?.(expected, record.scope, action, record.operation);
      if (result === 'revoked') retireReturn();
      return result === 'active' && !stopped && origin === expected && isVisible() && bindingIsCurrent(expected) && journalCurrent();
    } catch { return false; }
  }

  function retireReturn() {
    invalidatedLaunch = returnRecord;
    try {
      if (discovery && returnRaw !== null && journalCurrent()
        && retireListingReturnJournal(win!.sessionStorage, discovery, returnRaw)) {
        returnRaw = null;
        returnRecord = undefined;
      }
    } catch { /* An inaccessible journal remains unresolved. */ }
    finally { stop(); }
  }

  function publishReturnHold(expected: Origin, canceling = false) {
    const record = returnRecord;
    if (!stopped && record && origin === expected && isVisible() && bindingIsCurrent(expected)) {
      const retryDeparture = !returnRequest && departure?.record === record && departure.retry && departure.writer.canRetryDeparture()
        ? departure.retry : undefined;
      if (view.returnHold?.canceling === canceling && heldOrigin === expected && heldRecord === record
        && view.returnHold?.retryDeparture === retryDeparture) return;
      heldOrigin = expected;
      heldRecord = record;
      publish({ closed: true, returnHold: {
        listingId: expected.listingId, destination: expected.destination, canceling,
        cancel: () => { if (returnRecord === record) void cancelReturn(expected); },
        retryDeparture,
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
        && (!marketplaceOwner || !opened.checkpoint.recoveryPending())
        && read.snapshot.revision === intent.revision
        && Boolean(selectedListingQuestion(read.snapshot, intent.selection));
    } finally { opened.checkpoint.release(); }
  }

  function prepareReturn(admission: ListingAdmission, intent: ListingReturnIntent, entry: ListingReturnEntry, launch: Launch) {
    const expected = origin;
    const grant = decision;
    if (!expected || !grant || !discovery || view.admission !== admission || returnUnresolved()
      || !exactReturnSelection(expected, grant, intent)) return false;
    const writer = admission.checkpointWriter?.(intent.revision);
    if (marketplaceOwner && !writer?.ready(intent.revision)) return false;
    const operation = Object.freeze({
      flowId: grant.scope.flowId, listingId: expected.listingId, destination: expected.destination,
      requestId: win!.crypto.randomUUID(), previousAttemptId: returnRecord?.phase === 'canceled' ? returnRecord.receipt.attemptId : null,
      entry, revision: intent.revision, selection: Object.freeze({ ...intent.selection }),
    });
    if (!validListingReturnOperation(operation) || operation.requestId === returnRecord?.operation.requestId) return false;
    const record = { version: 1, scope: grant.scope, startedAt: grant.startedAt, expiresAt: deadline,
      operation, phase: 'pending', ...(writer && { ownerNavigation: true as const }) } as const;
    if (!returnAllowed(expected, record, 'prepare') || !saveReturn(record)) return false;
    const controller = new AbortController();
    returnRequest = controller;
    publishReturnHold(expected);
    const finishDeparture = () => {
      if (returnRequest !== controller) return;
      returnRequest = undefined;
      publishReturnHold(expected);
    };
    const acknowledge = async () => {
      try {
        const receipt = await listingReturnRequest(win!.fetch.bind(win), api, 'prepare', operation, record,
          grant.credential, controller.signal, { monotonicNow, authorizationTime: () => time() });
        const now = time();
        if (returnRequest !== controller || controller.signal.aborted || returnRecord !== record || !receipt
          || now === undefined || now >= receipt.expiresAt || !returnAllowed(expected, record, 'prepare')
          || !exactReturnSelection(expected, grant, intent)) return;
        const prepared = { ...record, phase: 'prepared', receipt } as const;
        if (!saveReturn(prepared)) return;
        const { receipt: preparedReceipt } = prepared;
        const preparedRaw = returnRaw;
        const current = () => !documentRetired && invalidatedLaunch !== prepared && journalCurrent(preparedRaw);
        const stillDeparting = () => {
          const now = time();
          return now !== undefined && now < receipt.expiresAt && now < deadline && !controller.signal.aborted
            && returnRequest === controller && returnRecord === prepared
            && returnAllowed(expected, prepared, 'prepare') && current() && !controller.signal.aborted;
        };
        const eligible = () => stillDeparting() && exactReturnSelection(expected, grant, intent);
        async function depart() {
          if (!eligible()) return;
          if (writer && (!await writer.depart(operation, preparedReceipt, stillDeparting) || !eligible())) return;
          const commitTime = time();
          if (commitTime === undefined || commitTime >= preparedReceipt.expiresAt || commitTime >= deadline
            || controller.signal.aborted || !current()) return;
          if (departure) departure.retry = undefined;
          launch(preparedReceipt, current);
        }
        if (writer) {
          departure = { record: prepared, writer, retry: () => {
            if (returnRequest || controller.signal.aborted || !writer.canRetryDeparture()) return;
            returnRequest = controller;
            publishReturnHold(expected);
            void depart().finally(finishDeparture);
          } };
        }
        publishReturnHold(expected);
        if (returnRequest === controller) await depart();
      } catch { /* The same operation remains available for cancellation. */ }
      finally { finishDeparture(); }
    };
    void acknowledge();
    return true;
  }

  async function cancelReturn(expected: Origin): Promise<void> {
    if (proposedReturnRaw !== undefined) {
      if (stopped || origin !== expected || !isVisible() || !bindingIsCurrent(expected) || !loadReturn()) return;
      if (returnRecord?.phase === 'canceled') return resume(expected);
    }
    const record = returnRecord;
    if (origin !== expected || !record || record.phase === 'canceled' || cancelingReturn) return;
    invalidatedLaunch = record;
    interruptReturn();
    if (!deps.clock || !returnAllowed(expected, record, 'cancel')) {
      publishReturnHold(expected);
      return;
    }
    const controller = new AbortController();
    returnRequest = controller;
    cancelingReturn = true;
    publishReturnHold(expected, true);
    try {
      withdraw();
      if (time() === undefined && !await deps.clock.refresh(controller.signal)) return;
      const current = () => returnRequest === controller && !controller.signal.aborted && returnRecord === record
        && returnAllowed(expected, record, 'cancel') && returnRequest === controller;
      if (!current()) return;
      const observed = deps.clock.lowerBound?.();
      if (observed !== undefined && observed >= deadline) return retireReturn();
      // The journal survives reload. A pending copy may lack an acknowledgement known to the original owner.
      if (record.ownerNavigation || marketplaceOwner) {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
        const event = listingNavigationEvent(record.operation, record.phase === 'prepared' ? record.receipt.attemptId : null);
        if (!await marketplaceOwner?.resolveNavigation(expected, record.scope, event, signal)
          || signal.aborted || !current()) return;
      }
      const before = time();
      if (before === undefined || before >= deadline) return;
      const credential = readRestoreCredential(win!.sessionStorage, record.scope);
      if (credential.status !== 'found' || !current()) return;
      const receipt = await listingReturnRequest(win!.fetch.bind(win), api, 'cancel', record.operation,
        record, credential.credential, controller.signal, {
          monotonicNow, authorizationTime: () => time(), liveCutoff: Math.min(deadline, record.expiresAt),
          preparedReceipt: record.phase === 'prepared' ? record.receipt : undefined,
        });
      const now = time();
      if (!receipt || now === undefined || now >= deadline || !current()
        || !saveReturn({ ...record, phase: 'canceled', receipt, prepared: record.phase === 'prepared' })) return;
      returnRequest = undefined;
      cancelingReturn = false;
      // Reopen using a fresh restore decision for the original credential, including the committed floor.
      acknowledgeCancellation(record);
      publish(CLOSED);
      if (discovery) await restore(expected, discovery);
    } catch { /* The same operation remains available for cancellation retry. */ }
    finally {
      if (returnRequest === controller) {
        returnRequest = undefined;
        cancelingReturn = false;
        publishReturnHold(expected);
      }
    }
  }

  function acknowledgeCancellation(record: ListingReturnJournal) {
    if (departure?.record === record) {
      departure.writer.canceled();
      departure = undefined;
    }
    if (record.phase === 'prepared') minimumRevision = Math.max(minimumRevision, record.operation.revision);
    readbackFailed();
    restoringDocument = true;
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
      publish({ admission });
    } catch { /* Missing, crossed and unresolved restores withhold the checkpoint. */ }
    finally {
      material?.fill(0);
      if (request === controller && !issued) readbackFailed();
    }
  }

  function resume(expected: Origin, renewClockRetry = false) {
    if (stopped || !isVisible() || !bindingIsCurrent(expected)) return;
    if (renewClockRetry) sealedClockRetryUsed = false;
    if (discovery && !loadReturn()) return;
    if (returnUnresolved()) {
      publishReturnHold(expected, cancelingReturn);
      if (!returnRequest) return cancelReturn(expected);
      return;
    }
    if (view.returnHold) publish(CLOSED);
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
        const writer = admission.checkpointWriter?.(0);
        if (marketplaceOwner && !writer?.canSeal()) return stop(true);
        let acceptedSeal: ListingSeal | undefined;
        const created = openCheckpoint({ ...admission.options, ...(writer && { listingWrite: {
          canSeal: writer.canSeal,
          sealed: (seal: ListingSeal) => { acceptedSeal = seal; },
        } }) }, 'start', admission.credential, key);
        if (created.status !== 'ready') return stop(true);
        try {
          const saved = created.checkpoint.accept({ type: 'edit-question', question: entry.question });
          const replaced = writer ? !!acceptedSeal : saved.status === 'accepted' && saved.snapshot.revision >= 1 && !!currentGrant(expected, grant);
          if (!replaced
            || !selector || !remember({ admission: selector, scope: grant.scope, startedAt: grant.startedAt, expiresAt: deadline })) {
            return stop(true);
          }
          sealed = true;
          entry = undefined;
          if (acceptedSeal) writer?.sealed(acceptedSeal);
          if (writer && !currentGrant(expected, grant)) {
            suspend();
            return;
          }
        } finally {
          created.checkpoint.release();
        }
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
      const delivered = await win.navigator.locks.request(VISIT_FENCE, async () => {
        if (!stillStarting(expected) || tabStorage.getItem(LISTING_TAB_FENCE) !== null || sharedStorage.getItem(VISIT_FENCE) !== null) return;
        // Hold the origin-wide lock until Set-Cookie processing and this admission have settled.
        // Leave the marker if the bootstrap acknowledgement is uncertain, even across a crash.
        sharedStorage.setItem(VISIT_FENCE, 'pending');
        let acknowledged = false;
        try {
          if (!await bootstrapListingVisit(fetcher, api) || !bindingIsCurrent(expected)
            || (marketplaceOwner ? stopped || !eligibleToStart(expected) : stopped && !entry)) return;
          sharedStorage.removeItem(VISIT_FENCE);
          acknowledged = true;
        } finally {
          if (!acknowledged) {
            try { void deps.abandonBootstrap?.(expected).catch(() => undefined); } catch { /* Cleanup remains pending. */ }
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
          return await deliverListingCheckpoint(fetcher, api, candidate);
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
    observeRoute,
    observeResource,
    bindResource: marketplaceOwner?.bindResource,
    checkpointWriter: marketplaceOwner?.checkpointWriter,
    dispose: retire,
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
