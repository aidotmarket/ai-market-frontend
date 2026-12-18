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

/** The dependency retains the server document ID, epoch, event comparisons and source fence.
 * The opaque lease must be stable for exactly that activation and must never carry secrets. */
export type ListingCheckpointOwner = {
  /** Resolve the exact local revision and current writer activation independently.
   * A successor needs acknowledged epoch transfer and resolution of outstanding work.
   * An existing lease can cover its own locally sealed revisions awaiting acknowledgement. */
  authorize: (context: ListingWriterContext, localRevision: number) => object | undefined;
  report: (context: ListingWriterContext, lease: object, event: WriterEvent, recover: boolean) => Promise<Status>;
};

export type ListingCheckpointWriter = {
  canSeal: () => boolean;
  sealed: (seal: ListingSeal) => void;
  ready: (revision: number) => boolean;
  beforeStream: (revision: number, signal: AbortSignal) => Promise<boolean>;
  takeStream: (revision?: number) => string | undefined;
  depart: (operation: ListingReturnOperation, receipt: ListingReturnReceipt, current: () => boolean) => Promise<boolean>;
  reconcileNavigation: () => Promise<boolean>;
  canceled: () => void;
  subscribe: (listener: () => void) => () => void;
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

    async function report(work: Work, readOnly: boolean, stillRequested?: () => boolean) {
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
      let result = await invoke(readOnly || work.sent);
      if (!readOnly && live() && result !== 'applied') {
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

    function pump(readOnly = false, stillRequested?: () => boolean): Promise<boolean> {
      if (activation.running) return activation.running;
      const work = activation.work[0];
      if (!work || activation.dispatchingTurn || work.stale || !valid()) return Promise.resolve(false);
      // Install the in-flight fence before calling the external dependency.
      const running = Promise.resolve().then(async () => {
        if (!valid()) return false;
        if (!await report(work, readOnly, stillRequested)) return false;
        activation.work.shift();
        if (work.event.type === 'seal') activation.accepted = work.event.revision;
        return true;
      }).finally(() => {
        activation.running = undefined;
        notify();
        const next = activation.work[0];
        if (next?.event.type === 'seal' && !next.blocked) void pump();
      });
      activation.running = running;
      return running;
    }

    // Reconcile unacknowledged edits after a publication is replaced. Navigation needs
    // the still-live original departure callback and is reconciled by that caller.
    if (!activation.navigation) void pump();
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
          const event = Object.freeze({ type: 'navigation' as const, attemptId: receipt.attemptId,
            operation: Object.freeze({ ...operation, selection: Object.freeze({ ...operation.selection }) }) });
          activation.navigation = { event, sent: false, blocked: false };
          activation.work.push(activation.navigation);
        }
        const work = activation.navigation;
        if (work.event.type !== 'navigation' || JSON.stringify(work.event.operation) !== JSON.stringify(operation)
          || work.event.attemptId !== receipt.attemptId) return false;
        return activation.work[0] === work && await pump(false, stillRequested) && valid() && stillRequested();
      },
      async reconcileNavigation() {
        const work = activation.navigation;
        if (!work || !activation.work.includes(work)) return true;
        if (activation.running) await activation.running;
        if (!work.sent) return valid();
        if (!activation.work.includes(work) || work.stale) return valid();
        return await pump(true) || (Boolean(work.stale) && valid());
      },
      canceled() {
        if (activation.navigation) {
          if (activation.work[0] === activation.navigation) activation.work.shift();
          activation.navigation = undefined;
          notify();
        }
      },
      subscribe(listener) {
        activation.listeners.add(listener);
        return () => { activation.listeners.delete(listener); };
      },
      retry: () => { if (!activation.navigation) void pump(); },
    };
  };
}
