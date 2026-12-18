import type { FlowScope } from './checkpoint';
import { isRevision } from './state';

type ListingScope = Extract<FlowScope, { kind: 'listing' }>;

type TurnIdentity = Readonly<{ ordinal: number; turnId: string }>;
type SealKind = { kind: 'edit' } | ({ kind: 'pending-turn' | 'terminal-turn' | 'interrupted-recovery' } & TurnIdentity);
export type ListingSealEvent = Readonly<{
  id: string;
  previousRevision: number;
  revision: number;
} & SealKind>;

export type ListingWriterBinding = Readonly<{
  document: symbol;
  publication: symbol;
  scope: Readonly<ListingScope>;
  accountId: string | null;
  sessionGeneration: string;
}>;

type Observation = 'applied' | 'pending' | 'stale' | 'denied' | 'unavailable';

export type ListingCheckpointOwner = {
  /** Resolve the exact, independently owned publication. The lease is unique per activation. */
  authorize(binding: ListingWriterBinding, revision: number, deadline: number): Readonly<{
    lease: object;
    publication: symbol;
    revision: number;
    deadline: number;
  }> | undefined;
  /** Retain the immutable backend comparison inputs for this ID before dispatch. Recovery
   * observes the exact event. Pending permits only a submission of the same event. */
  report(binding: ListingWriterBinding, lease: object, event: ListingSealEvent, recover: boolean): Promise<Observation>;
};

export type ListingWriterOptions = {
  owner: ListingCheckpointOwner;
  document: symbol;
  publication: symbol;
  /** The publisher synchronously aborts on withdrawal, including transient binding changes. */
  signal: AbortSignal;
};

export type ListingDispatchState = Readonly<{
  deadline: number;
  pendingTurn?: TurnIdentity;
  events: readonly ListingSealEvent[];
}>;

const opaqueId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

function validTurn(value: TurnIdentity | undefined) {
  return !!value && isRevision(value.ordinal) && value.ordinal > 0
    && typeof value.turnId === 'string' && opaqueId.test(value.turnId);
}

export function validListingDispatch(value: ListingDispatchState, revision: number) {
  if (!value || !isRevision(value.deadline) || !Array.isArray(value.events)
    || (value.pendingTurn !== undefined && !validTurn(value.pendingTurn))) return false;
  const eventIds = new Set<string>();
  const turnIds = new Map<number, string>();
  // The pending seal may already have been acknowledged. Compare only identities still present.
  if (value.pendingTurn) turnIds.set(value.pendingTurn.ordinal, value.pendingTurn.turnId);
  return value.events.every((event: ListingSealEvent, i) => {
    if (!event || typeof event.id !== 'string' || !opaqueId.test(event.id) || eventIds.has(event.id)
      || !isRevision(event.previousRevision) || event.revision !== event.previousRevision + 1
      || event.revision !== revision - value.events.length + i + 1) return false;
    eventIds.add(event.id);
    if (event.kind === 'edit') return true;
    if ((event.kind !== 'pending-turn' && event.kind !== 'terminal-turn' && event.kind !== 'interrupted-recovery')
      || !validTurn(event)) return false;
    const turnId = turnIds.get(event.ordinal);
    if (turnId !== undefined && turnId !== event.turnId) return false;
    turnIds.set(event.ordinal, event.turnId);
    return true;
  });
}

export function appendListingSeal(state: ListingDispatchState, previousRevision: number, kind: SealKind) {
  const event: ListingSealEvent = Object.freeze({
    ...kind, id: crypto.randomUUID(), previousRevision, revision: previousRevision + 1,
  });
  const pendingTurn = kind.kind === 'pending-turn' ? { ordinal: kind.ordinal, turnId: kind.turnId }
    : kind.kind === 'edit' ? state.pendingTurn : undefined;
  return { ...state, pendingTurn, events: [...state.events, event] };
}

const claims = new WeakMap<object, object>();

/** One serialized observer per lease. The checkpoint owns both the outbox and the live storage fence. */
export function attachListingWriter(
  owner: ListingCheckpointOwner,
  binding: ListingWriterBinding,
  signal: AbortSignal,
  current: () => { revision: number; deadline: number } | undefined,
  head: () => ListingSealEvent | undefined,
  acknowledge: (event: ListingSealEvent) => boolean,
) {
  const claim = {};
  let lease: object | undefined;
  let retired = false;
  let blocked = false;
  let stale = false;
  // Every entry present on attach must be reconciled before the restored copy can seal.
  let recovering = !!head();
  let running: Promise<boolean> | undefined;
  let cancelReport: (() => void) | undefined;

  function release() {
    retired = true;
    signal.removeEventListener('abort', release);
    if (lease && claims.get(lease) === claim) claims.delete(lease);
    cancelReport?.();
  }
  signal.addEventListener('abort', release, { once: true });
  if (signal.aborted) release();

  function authorize() {
    if (retired) return;
    try {
      const before = current();
      const authority = before && owner.authorize(binding, before.revision, before.deadline);
      const decision = authority && { ...authority };
      const after = decision && current();
      if (!retired && decision && before && after
        && decision.publication === binding.publication
        && decision.revision === before.revision && decision.revision === after.revision
        && decision.deadline === before.deadline && decision.deadline === after.deadline
        && (!lease || lease === decision.lease)) {
        const previous = claims.get(decision.lease);
        if (!previous || previous === claim) {
          lease = decision.lease;
          claims.set(lease, claim);
          return lease;
        }
      }
    } catch { /* An uncertain authority check cannot dispatch a report. */ }
    if (lease) release();
  }

  async function report(event: ListingSealEvent, recover: boolean): Promise<Observation> {
    const currentLease = authorize();
    if (!currentLease || head() !== event) return 'unavailable';
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const limit = new Promise<Observation>(resolve => {
        cancelReport = () => resolve('unavailable');
        timer = setTimeout(cancelReport, 10_000);
      });
      return await Promise.race([owner.report(binding, currentLease, event, recover), limit]);
    } catch {
      return 'unavailable';
    } finally {
      clearTimeout(timer);
      cancelReport = undefined;
    }
  }

  function pump(retry = false): Promise<boolean> {
    if (running) return running;
    const event = head();
    if (retired || stale || !event || (blocked && !retry)) return Promise.resolve(false);
    // Restored and retried events always begin with exact read-only recovery.
    const recover = retry || recovering;
    running = Promise.resolve().then(async () => {
      let result = await report(event, recover);
      if (recover && result === 'pending') result = await report(event, false);
      if (!authorize() || head() !== event) return false;
      stale = result === 'stale' || result === 'denied';
      if (result !== 'applied' || !acknowledge(event)) {
        blocked = true;
        return false;
      }
      blocked = false;
      if (!head()) recovering = false;
      return true;
    }).catch(() => {
      blocked = true;
      return false;
    }).finally(() => {
      running = undefined;
      if (!blocked && !retired && head() !== event && head()) void pump();
    });
    return running;
  }

  return {
    live: () => !retired,
    recovering: () => recovering,
    canSeal: () => !recovering && !blocked && !!authorize(),
    drain: () => { void pump(); },
    retry: () => pump(true),
    release,
  };
}
