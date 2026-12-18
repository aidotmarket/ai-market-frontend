import { scopeMatches } from './checkpoint';
import type { ListingAdmissionOrigin } from './listing-admission';
import type { ListingReturnOperation, ListingReturnReceipt } from './listing-admission-http';
import type { ListingScope } from './listing';

export type ListingSeal = Readonly<{
  previousRevision: number;
  revision: number;
  kind: 'edit' | 'pending-turn' | 'terminal-turn' | 'interrupted-recovery';
  ordinal?: number;
}>;

export type ListingWriterContext = Readonly<ListingAdmissionOrigin & {
  routeVisit: symbol;
  scope: Readonly<ListingScope>;
  accountId: string | null;
}>;

type WriterEvent = Readonly<
  | ({ type: 'seal'; id: string; turnId?: string } & ListingSeal)
  | { type: 'navigation'; operation: Readonly<ListingReturnOperation>; attemptId: string }
>;
type Status = 'applied' | 'pending' | 'stale' | 'denied' | 'unavailable';
export type ListingNavigationEvent = Extract<WriterEvent, { type: 'navigation' }>;
/** A pending journal may identify the original operation before its receipt has been acknowledged. */
export type ListingNavigationLookup = Readonly<Omit<ListingNavigationEvent, 'attemptId'> & { attemptId: string | null }>;

/** The dependency retains the server document ID, epoch, event comparisons and source fence.
 * The opaque lease must be stable for exactly that activation and must never carry secrets. */
export type ListingCheckpointOwner = {
  /** Resolve the exact local revision and current writer activation independently.
   * A successor needs acknowledged epoch transfer and resolution of outstanding work.
   * An existing lease can cover its own locally sealed revisions awaiting acknowledgement. */
  authorize: (context: ListingWriterContext, localRevision: number) => object | undefined;
  report: (context: ListingWriterContext, lease: object, event: WriterEvent, recover: boolean) => Promise<Status>;
  /** Resolve the exact original event under fresh authority, even after its writer or document is gone.
   * Never-sent requires positive proof that the original event cannot still be dispatched or committed. */
  resolveNavigation?: (context: ListingWriterContext, event: ListingNavigationLookup, signal: AbortSignal)
    => Promise<Status | 'unknown' | 'never-sent'>;
};

export type ListingCheckpointWriter = {
  canSeal: () => boolean;
  sealed: (seal: ListingSeal) => void;
  ready: (revision: number) => boolean;
  beforeStream: (revision: number, signal: AbortSignal) => Promise<boolean>;
  takeStream: (revision?: number) => string | undefined;
  depart: (operation: ListingReturnOperation, receipt: ListingReturnReceipt, current: () => boolean) => Promise<boolean>;
  canRetryDeparture: () => boolean;
  canceled: () => void;
  subscribe: (listener: () => void) => () => void;
  canRetry: () => boolean;
  retry: () => void;
};

type Work = { event: WriterEvent; sent: boolean; blocked: boolean; stale?: boolean };
type Activation = {
  lease: object;
  context: ListingWriterContext;
  tail: number;
  accepted: number;
  work: Work[];
  navigation?: Work;
  running?: Promise<boolean>;
  dispatchingTurn: boolean;
  pendingTurn?: { revision: number; id: string };
  streamPermit?: { revision: number; id: string };
  listeners: Set<() => void>;
};

export function listingNavigationEvent<Attempt extends string | null>(operation: ListingReturnOperation, attemptId: Attempt) {
  return Object.freeze({ type: 'navigation' as const, attemptId,
    operation: Object.freeze({ ...operation, selection: Object.freeze({ ...operation.selection }) }) });
}

/** One queue per live writer. A replacement needs the independent owner's resolved authorization. */
export function createListingCheckpointWriters(owner: ListingCheckpointOwner, id: () => string) {
  const activations = new WeakMap<object, Activation>();

  return function open(context: ListingWriterContext, revision: number, current: () => boolean,
    generation: () => number): ListingCheckpointWriter | undefined {
    function authorized(localRevision: number) {
      const before = generation();
      try {
        if (!current()) return;
        const lease = owner.authorize(context, localRevision);
        if (lease && current() && before === generation()) return lease;
      } catch { /* Authority is unavailable. */ }
    }

    const lease = authorized(revision);
    if (!lease) return;
    let state = activations.get(lease);
    if (state && (state.tail !== revision || state.context.routeVisit !== context.routeVisit
      || state.context.authOwner !== context.authOwner || state.context.accountId !== context.accountId
      || !scopeMatches(state.context.scope, context.scope))) return;
    if (!state) {
      state = { lease, context, tail: revision, accepted: revision, dispatchingTurn: false, work: [], listeners: new Set() };
      activations.set(lease, state);
    }
    const activation = state;
    const valid = () => authorized(activation.tail) === lease;
    const notify = () => activation.listeners.forEach(listener => listener());
    const canSeal = () => !activation.navigation && !activation.work[0]?.blocked && valid();

    async function report(work: Work, stillRequested?: () => boolean) {
      const before = generation();
      const live = () => before === generation() && valid() && (stillRequested?.() ?? true) && before === generation();
      async function invoke(recover: boolean): Promise<Status> {
        if (!live()) return 'unavailable';
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
          const limit = new Promise<Status>(resolve => { timeout = setTimeout(() => resolve('unavailable'), 10_000); });
          if (!recover) work.sent = true;
          return await Promise.race([owner.report(activation.context, activation.lease, work.event, recover), limit]);
        }
        catch { return 'unavailable'; }
        finally { clearTimeout(timeout); }
      }
      let result = await invoke(work.sent);
      if (live() && result !== 'applied') {
        work.blocked = true;
        notify();
        if (result === 'unavailable') result = await invoke(true);
        if (live() && result === 'pending') result = await invoke(false);
      }
      if (!live() || result !== 'applied') {
        work.blocked = true;
        work.stale = live() && result === 'stale';
        return false;
      }
      return true;
    }

    function pump(stillRequested?: () => boolean): Promise<boolean> {
      if (activation.running) return activation.running;
      const work = activation.work[0];
      if (!work || activation.dispatchingTurn || work.stale || !valid()) return Promise.resolve(false);
      // Install the in-flight fence before calling the external dependency.
      const running = Promise.resolve().then(async () => {
        if (activation.work[0] !== work || !valid()) return false;
        if (!await report(work, stillRequested)) return false;
        if (activation.work[0] !== work) return false;
        activation.work.shift();
        if (work.event.type === 'seal') activation.accepted = work.event.revision;
        return true;
      }).finally(() => {
        if (activation.running !== running) return;
        activation.running = undefined;
        notify();
        const next = activation.work[0];
        if (next?.event.type === 'seal' && !next.blocked) void pump();
      });
      activation.running = running;
      return running;
    }

    // A replacement may resume edits under the same lease. Only the original departure can launch.
    if (!activation.navigation) void pump();
    const canRetry = () => !activation.navigation && !activation.running && !activation.dispatchingTurn
      && !!activation.work[0] && !activation.work[0].stale && valid();
    return {
      canSeal,
      sealed(seal) {
        if (seal.previousRevision !== activation.tail) return;
        if (seal.kind === 'pending-turn') activation.pendingTurn = { revision: seal.revision, id: id() };
        const turnId = seal.ordinal === undefined ? undefined : activation.pendingTurn?.id;
        const event = Object.freeze({ ...seal, type: 'seal' as const, id: id(), ...(turnId && { turnId }) });
        activation.tail = seal.revision;
        activation.work.push({ event, sent: false, blocked: false });
        if (seal.kind === 'terminal-turn' || seal.kind === 'interrupted-recovery') {
          activation.pendingTurn = undefined;
          activation.streamPermit = undefined;
          activation.dispatchingTurn = false;
        }
        void pump();
        notify();
      },
      ready: value => value === activation.accepted && value === activation.tail && !activation.work.length
        && activation.pendingTurn === undefined && !activation.dispatchingTurn && canSeal(),
      async beforeStream(value, signal) {
        while (!signal.aborted && valid() && value === activation.pendingTurn?.revision
          && !activation.dispatchingTurn && !activation.navigation) {
          if (!activation.work.length && activation.accepted >= value && activation.tail === activation.accepted) {
            activation.dispatchingTurn = true;
            activation.streamPermit = activation.pendingTurn;
            return true;
          }
          if (activation.work[0]?.blocked || !await pump()) break;
        }
        return false;
      },
      takeStream(value) {
        const permit = activation.streamPermit;
        if (!permit || permit.revision !== value || !valid()) return;
        activation.streamPermit = undefined;
        return permit.id;
      },
      async depart(operation, receipt, stillRequested) {
        if (!valid() || activation.dispatchingTurn || operation.revision !== activation.accepted
          || operation.revision !== activation.tail) return false;
        if (!activation.navigation) {
          if (activation.work.length) return false;
          const event = listingNavigationEvent(operation, receipt.attemptId);
          activation.navigation = { event, sent: false, blocked: false };
          activation.work.push(activation.navigation);
        }
        const work = activation.navigation;
        if (work.event.type !== 'navigation' || JSON.stringify(work.event.operation) !== JSON.stringify(operation)
          || work.event.attemptId !== receipt.attemptId) return false;
        return activation.work[0] === work && await pump(stillRequested) && valid() && stillRequested();
      },
      canRetryDeparture: () => !!activation.navigation && activation.work[0] === activation.navigation
        && !activation.navigation.stale && !activation.running && valid(),
      canceled() {
        if (activation.navigation) {
          if (activation.work[0] === activation.navigation) {
            activation.work.shift();
            // The independently resolved and canceled navigation no longer owns the queue.
            activation.running = undefined;
          }
          activation.navigation = undefined;
          notify();
        }
      },
      subscribe(listener) {
        activation.listeners.add(listener);
        return () => { activation.listeners.delete(listener); };
      },
      canRetry,
      retry: () => { if (canRetry()) void pump(); },
    };
  };
}
