import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { CheckoutHandoff } from '@/api/checkout';

type PurchaseIds = Pick<CheckoutHandoff, 'order_id' | 'transaction_id'>;
type HandoffObservation = Pick<CheckoutHandoff, 'handoff_id' | 'listing_id' | 'version_id' | 'price_cents'
  | 'currency' | 'license_sha256' | 'covenant_sha256' | 'rider_sha256'> & PurchaseIds & { status: 'open' | 'consumed' };
type Refusal = 'transient' | 'purchase-lost' | 'binding' | 'terminal';
type Outcome<T> = { facts: T } | { refusal: 'transient' | 'binding-changed' | 'terminal' };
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
  claimView: symbol;
  recoverable: boolean;
  terms?: ReturnType<typeof observationTerms>;
  consumed: boolean;
  ids: PurchaseIds;
  refusal?: Refusal;
  refusalRevision: number;
  sequence: Record<OperationKind, number>;
  pending: Set<Operation>;
}

const refusalPriority = { transient: 1, 'purchase-lost': 2, binding: 3, terminal: 4 };

/** In-memory coordination for handoff claims. The caller owns replay and presentation. */
export function createHandoffOperationTracker() {
  const scopes = new Map<string, Scope>();

  function openReview(buyerId: string, handoffToken: string) {
    if (!buyerId || !handoffToken) throw new Error('A buyer and handoff token are required');
    const key = bytesToHex(sha256(new TextEncoder().encode(JSON.stringify([buyerId, handoffToken]))));
    const view = Symbol();
    const scope: Scope = scopes.get(key) ?? {
      views: 0, claimView: view, recoverable: false, consumed: false, ids: {}, refusalRevision: 0,
      sequence: { inspection: 0, purchase: 0 }, pending: new Set<Operation>(),
    };
    scopes.set(key, scope);
    scope.views++;
    scope.claimView = view;
    let active = true;
    let releasedAsLastView = false;

    function cleanup() {
      if (!scope.views && !scope.pending.size && !scope.recoverable) scopes.delete(key);
    }

    function begin<T extends PurchaseIds>(kind: OperationKind, getObservation: (facts: T) => HandoffObservation | undefined) {
      if (!active) throw new Error('This handoff review has been released');
      const sequence = ++scope.sequence[kind];
      const refusalAtStart = scope.refusalRevision;
      let settle!: () => void;
      const settled = new Promise<void>(resolve => { settle = resolve; });
      const operation: Operation = { kind, openBindingRace: false, settled };
      // Remember local overlap on an open handoff even if the purchase settles first.
      if (scope.terms && !scope.consumed) {
        for (const other of scope.pending) {
          if (other.kind !== kind) operation.openBindingRace = other.openBindingRace = true;
        }
      }
      scope.pending.add(operation);
      let acceptedRevision: number | undefined;
      let ids: PurchaseIds = {};
      let observedOpen = false;

      function refuse(refusal: Refusal) {
        const supersedes = !scope.refusal || refusalPriority[refusal] >= refusalPriority[scope.refusal];
        if (supersedes) scope.refusal = refusal;
        // A lost purchase invalidates earlier inspections even under a stronger refusal.
        if (supersedes || refusal === 'purchase-lost') scope.refusalRevision++;
      }

      function finish(outcome: Outcome<T>) {
        if (!scope.pending.delete(operation)) return;
        try {
          if ('refusal' in outcome) {
            if (outcome.refusal === 'binding-changed') {
              // Consumption can race an inspection after the local purchase has stopped pending.
              const knownOpen = scope.terms && !scope.consumed;
              const recoverable = kind === 'inspection' && (knownOpen || operation.openBindingRace);
              refuse(recoverable ? 'binding' : 'terminal');
            } else {
              refuse(kind === 'purchase' && outcome.refusal === 'transient' ? 'purchase-lost' : outcome.refusal);
            }
            return;
          }

          const observation = getObservation(outcome.facts);
          const terms = observation && observationTerms(observation);
          observedOpen = observation?.status === 'open';
          const { order_id, transaction_id } = outcome.facts;
          ids = { order_id, transaction_id };
          if (!matchesIds(scope.ids, ids)
            || (observedOpen && scope.consumed)
            || (terms && scope.terms?.some((fact, index) => fact !== terms[index]))) {
            refuse('transient');
            return;
          }
          if (!scope.terms && !terms) return;
          if (scope.refusal === 'terminal') return;

          // A receipt already in flight at a refusal cannot revalidate the claim.
          if (scope.refusal && observation) {
            const needsBoundReceipt = scope.refusal === 'binding' || scope.refusal === 'purchase-lost';
            if (refusalAtStart !== scope.refusalRevision || [...scope.pending].some(other => other.kind === 'purchase')
              || (needsBoundReceipt && (observation.status !== 'consumed' || !order_id || !transaction_id))) return;
            delete scope.refusal;
            scope.refusalRevision++;
          }
          scope.terms ??= terms;
          scope.consumed ||= !observation || observation.status === 'consumed';
          scope.ids.order_id ??= order_id;
          scope.ids.transaction_id ??= transaction_id;
          if (!scope.refusal) acceptedRevision = scope.refusalRevision;
        } finally {
          settle();
          cleanup();
        }
      }

      return {
        finish,
        // Call synchronously at the point of allowing a retry, receipt link, or navigation.
        canUseResult: () => active && scope.pending.size === 0 && !scope.refusal
          && sequence === scope.sequence[kind] && acceptedRevision === scope.refusalRevision
          && !(observedOpen && scope.consumed) && matchesIds(scope.ids, ids),
      };
    }

    return {
      // A settled request can release replay after its view unmounts if that view still owns the claim.
      setRecoverableClaim: (recoverable: boolean) => {
        if (scopes.get(key) !== scope
          || (!active && (recoverable || !releasedAsLastView || scope.claimView !== view))) return;
        if (recoverable) scope.claimView = view;
        scope.recoverable = recoverable;
        cleanup();
      },
      beginInspection: () => begin<HandoffObservation>('inspection', facts => facts),
      beginPurchase: () => begin<PurchaseIds>('purchase', () => undefined),
      async waitForIdle() {
        while (scope.pending.size) await Promise.all([...scope.pending].map(operation => operation.settled));
      },
      release() {
        if (!active) return;
        active = false;
        scope.views--;
        releasedAsLastView = scope.views === 0;
        cleanup();
      },
    };
  }

  return { openReview };
}
