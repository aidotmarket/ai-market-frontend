import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { CheckoutHandoff } from '@/api/checkout';

type PurchaseIds = Pick<CheckoutHandoff, 'order_id' | 'transaction_id'>;
type HandoffObservation = Pick<CheckoutHandoff, 'handoff_id' | 'listing_id' | 'version_id' | 'price_cents'
  | 'currency' | 'license_sha256' | 'covenant_sha256' | 'rider_sha256'> & PurchaseIds & { status: 'open' | 'consumed' };
type Refusal = 'gate' | 'transient' | 'receipt' | 'binding' | 'terminal';
type Outcome<T> = { facts: T; receipt?: 'processing' | 'finalised' | 'closed' }
  | { refusal: Exclude<Refusal, 'binding'> | 'binding-changed' } | { rejected: true };
type OperationKind = 'inspection' | 'purchase';

function observationTerms(facts: HandoffObservation) {
  return [facts.handoff_id, facts.listing_id, facts.version_id, facts.price_cents, facts.currency,
    facts.license_sha256, facts.covenant_sha256, facts.rider_sha256];
}

function matchesIds(known: PurchaseIds, candidate: PurchaseIds): boolean {
  return (known.order_id === undefined || candidate.order_id === known.order_id)
    && (known.transaction_id === undefined || candidate.transaction_id === known.transaction_id);
}

interface Operation {
  kind: OperationKind;
  openBindingRace: boolean;
  settled: Promise<void>;
}

interface Scope {
  views: number;
  recoverable: boolean;
  terms?: ReturnType<typeof observationTerms>;
  consumed: boolean;
  ids: PurchaseIds;
  refusal?: Refusal;
  refusalRevision: number;
  sequence: Record<OperationKind, number>;
  pending: Set<Operation>;
  listeners: Set<() => void>;
  revision: number;
  purchaseRevision: number;
  orderOnly: boolean;
  closed: boolean;
}

const refusalPriority = { gate: 0, transient: 1, receipt: 2, binding: 3, terminal: 4 };

/** In-memory coordination for handoff claims. The caller owns replay and presentation. */
export function createHandoffOperationTracker() {
  const scopes = new Map<string, Scope>();

  function openReview(buyerId: string, handoffToken: string) {
    if (!buyerId || !handoffToken) throw new Error('A buyer and handoff token are required');
    const key = bytesToHex(sha256(new TextEncoder().encode(JSON.stringify([buyerId, handoffToken]))));
    const scope: Scope = scopes.get(key) ?? {
      views: 0, recoverable: false, consumed: false, ids: {}, refusalRevision: 0,
      sequence: { inspection: 0, purchase: 0 }, pending: new Set<Operation>(),
      listeners: new Set(), revision: 0, purchaseRevision: 0, orderOnly: false, closed: false,
    };
    scopes.set(key, scope);
    scope.views++;
    let active = true;

    function cleanup() {
      if (!scope.views && !scope.pending.size && !scope.recoverable) scopes.delete(key);
    }

    function notify() {
      scope.revision++;
      for (const listener of scope.listeners) listener();
    }

    function begin<T extends PurchaseIds>(kind: OperationKind, getObservation: (facts: T) => HandoffObservation | undefined,
      allowRecovery: boolean) {
      if (!active) throw new Error('This handoff review has been released');
      const sequence = ++scope.sequence[kind];
      const refusalAtStart = scope.refusalRevision;
      const purchaseAtStart = scope.purchaseRevision;
      let settle!: () => void;
      const settled = new Promise<void>(resolve => { settle = resolve; });
      const operation: Operation = { kind, openBindingRace: false, settled };
      // Every pending operation gates actions. Only overlap on a known open handoff can explain a binding refusal.
      if (scope.terms && !scope.consumed) {
        for (const other of scope.pending) {
          if (other.kind !== kind) operation.openBindingRace = other.openBindingRace = true;
        }
      }
      scope.pending.add(operation);
      notify();
      let acceptedRevision: number | undefined;
      let ids: PurchaseIds = {};
      let observedOpen = false;
      let verifiedClosedReceipt = false;
      let finalised = false;
      let processing = false;

      function refuse(refusal: Refusal) {
        if (!scope.refusal || refusalPriority[refusal] >= refusalPriority[scope.refusal]) {
          scope.refusal = refusal;
        }
        scope.refusalRevision++;
      }

      function finish(outcome: Outcome<T>) {
        if (!scope.pending.delete(operation)) return;
        try {
          if ('rejected' in outcome) return;
          if ('refusal' in outcome) {
            const refusal = outcome.refusal === 'binding-changed'
              ? kind === 'inspection' && operation.openBindingRace ? 'binding' : 'terminal'
              : outcome.refusal;
            refuse(refusal);
            return;
          }

          const observation = getObservation(outcome.facts);
          const terms = observation && observationTerms(observation);
          observedOpen = observation?.status === 'open';
          const { order_id, transaction_id } = outcome.facts;
          ids = { order_id, transaction_id };
          finalised = outcome.receipt === 'finalised' || outcome.receipt === 'closed';
          processing = outcome.receipt === 'processing';
          if (!matchesIds(scope.ids, ids)
            || (observedOpen && scope.consumed)
            || (terms && scope.terms?.some((fact, index) => fact !== terms[index]))) {
            const conflictingBinding = scope.refusal === 'binding' && observation?.status === 'consumed'
              && ((!!order_id && !!scope.ids.order_id && order_id !== scope.ids.order_id)
                || (!!transaction_id && !!scope.ids.transaction_id && transaction_id !== scope.ids.transaction_id));
            refuse(conflictingBinding ? 'terminal' : 'transient');
            return;
          }
          if (!scope.terms && !terms) return;
          if (observation?.status === 'consumed' && outcome.receipt === 'closed'
            && (scope.refusal !== 'binding' || (allowRecovery && refusalAtStart === scope.refusalRevision
              && !!order_id && !!transaction_id && ![...scope.pending].some(other => other.kind === 'purchase')))) {
            verifiedClosedReceipt = true;
            scope.closed = true;
            scope.terms ??= terms;
            scope.consumed = true;
            scope.ids.order_id ??= order_id;
            scope.ids.transaction_id ??= transaction_id;
          }
          if (scope.refusal === 'terminal') return;

          // A receipt already in flight at a refusal cannot revalidate the claim. A binding race needs a fresh bound receipt.
          if (scope.refusal && observation) {
            if (!allowRecovery || refusalAtStart !== scope.refusalRevision
              || [...scope.pending].some(other => other.kind === 'purchase')
              || (observedOpen && scope.refusal !== 'gate')
              || (outcome.receipt === 'finalised' && !order_id)
              || (scope.refusal === 'receipt' && !finalised)
              || (scope.refusal === 'binding' && (observedOpen || !order_id || !transaction_id))) return;
            if (finalised || scope.refusal === 'receipt') scope.orderOnly = true;
            delete scope.refusal;
            scope.refusalRevision++;
          }
          scope.terms ??= terms;
          scope.consumed ||= !observation || observation.status === 'consumed';
          scope.ids.order_id ??= order_id;
          scope.ids.transaction_id ??= transaction_id;
          if (kind === 'purchase') scope.purchaseRevision++;
          if (!scope.refusal) acceptedRevision = scope.refusalRevision;
        } finally {
          settle();
          notify();
          cleanup();
        }
      }

      const isCurrent = () => active && sequence === scope.sequence[kind];
      function access() {
        if (!isCurrent() || scope.pending.size || !matchesIds(scope.ids, ids)) return;
        if (verifiedClosedReceipt) return 'order';
        if (scope.refusal || acceptedRevision !== scope.refusalRevision || scope.closed) return;
        if ((processing && purchaseAtStart !== scope.purchaseRevision) || (observedOpen && scope.consumed)) return;
        if (scope.orderOnly) return kind === 'inspection' && finalised ? 'order' : undefined;
        return 'checkout';
      }

      // Check synchronously before permitting a retry, receipt link, or navigation.
      return { finish, isCurrent, access, canUseResult: () => access() === 'checkout' };
    }

    return {
      // A settled request can release replay after its originating view unmounts.
      setRecoverableClaim: (recoverable: boolean) => {
        if (scopes.get(key) !== scope || (recoverable && !active)) return;
        scope.recoverable = recoverable;
        cleanup();
      },
      beginInspection: (allowRecovery = true) => begin<HandoffObservation>('inspection', facts => facts, allowRecovery),
      beginPurchase: () => begin<PurchaseIds>('purchase', () => undefined, false),
      isActive: () => active,
      hasPurchaseClaim: () => scope.consumed || [...scope.pending].some(other => other.kind === 'purchase'),
      getRefusal: () => scope.refusal,
      isPending: () => scope.pending.size > 0,
      getRevision: () => scope.revision,
      subscribe(listener: () => void) {
        scope.listeners.add(listener);
        return () => { scope.listeners.delete(listener); };
      },
      async waitForIdle() {
        while (scope.pending.size) await Promise.all([...scope.pending].map(operation => operation.settled));
      },
      release() {
        if (!active) return;
        active = false;
        scope.views--;
        cleanup();
      },
    };
  }

  return { openReview };
}
