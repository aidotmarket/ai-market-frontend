import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { CheckoutHandoff } from '@/api/checkout';
import type { LicenseAcceptanceFields } from '@/types';
import { checkoutReplayKey } from './checkout-replay';

type PurchaseIds = Pick<CheckoutHandoff, 'order_id' | 'transaction_id'>;
type HandoffObservation = Pick<CheckoutHandoff, 'handoff_id' | 'listing_id' | 'version_id' | 'price_cents'
  | 'currency' | 'expires_at' | 'license_sha256' | 'covenant_sha256' | 'rider_sha256'> & PurchaseIds & { status: 'open' | 'consumed' };
type Refusal = 'gate' | 'transient' | 'purchase-gate' | 'receipt' | 'purchase-lost' | 'binding' | 'terminal';
type Outcome<T> = { facts: T; receipt?: 'processing' | 'finalised' | 'closed' }
  | { refusal: Exclude<Refusal, 'binding' | 'purchase-lost' | 'purchase-gate'> | 'binding-changed' | 'binding-terminal' | 'retry' };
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
  settled: Promise<void>;
}

interface Scope {
  views: Set<symbol>;
  claimView: symbol;
  recoverable: boolean;
  acceptance?: LicenseAcceptanceFields;
  savedAcceptances: Map<string, LicenseAcceptanceFields>;
  terms?: ReturnType<typeof observationTerms>;
  hasObservedOpen: boolean;
  consumed: boolean;
  ids: PurchaseIds;
  refusal?: Refusal;
  refusalRevision: number;
  sequence: Record<OperationKind, number>;
  pending: Set<Operation>;
  listeners: Set<() => void>;
  revision: number;
  purchaseRevision: number;
  lossRevision: number;
  reconciledLossRevision: number;
  bindingReceiptRequired: boolean;
  orderOnly: boolean;
  closedAtLossRevision?: number;
}

const refusalPriority = { gate: 0, transient: 1, 'purchase-gate': 2, 'purchase-lost': 3, receipt: 4, binding: 5, terminal: 6 };

/** In-memory coordination for handoff claims and their frozen acceptance. */
export function createHandoffOperationTracker() {
  const scopes = new Map<string, Scope>();

  function openReview(buyerId: string, handoffToken: string) {
    if (!buyerId || !handoffToken) throw new Error('A buyer and handoff token are required');
    const key = bytesToHex(sha256(new TextEncoder().encode(JSON.stringify([buyerId, handoffToken]))));
    const view = Symbol();
    const scope: Scope = scopes.get(key) ?? {
      views: new Set(), claimView: view, recoverable: false, hasObservedOpen: false, consumed: false,
      ids: {}, savedAcceptances: new Map(), refusalRevision: 0,
      sequence: { inspection: 0, purchase: 0 }, pending: new Set<Operation>(),
      listeners: new Set(), revision: 0, purchaseRevision: 0, lossRevision: 0, reconciledLossRevision: 0,
      bindingReceiptRequired: false, orderOnly: false,
    };
    scopes.set(key, scope);
    scope.views.add(view);
    scope.claimView = view;

    function hasSettledClosure() {
      return !scope.pending.size && scope.closedAtLossRevision === scope.lossRevision
        && scope.refusal !== 'binding';
    }

    function cleanup() {
      if (hasSettledClosure()) scope.recoverable = false;
      if (!scope.recoverable || scope.refusal === 'terminal') {
        delete scope.acceptance;
        scope.savedAcceptances.clear();
      }
      if (!scope.views.size && !scope.pending.size && !scope.recoverable) scopes.delete(key);
    }

    function notify() {
      scope.revision++;
      for (const listener of scope.listeners) listener();
    }

    const hasPurchaseClaim = () => scope.consumed || [...scope.pending].some(other => other.kind === 'purchase');

    function canRecoverOpen(explicit: boolean) {
      if (!explicit || hasPurchaseClaim() || scope.bindingReceiptRequired
        || scope.lossRevision !== scope.reconciledLossRevision) return false;
      if (scope.refusal === 'purchase-gate') return scope.hasObservedOpen;
      return !scope.recoverable && (scope.refusal === 'gate' || scope.refusal === 'transient');
    }

    function begin<T extends PurchaseIds>(kind: OperationKind, getObservation: (facts: T) => HandoffObservation | undefined,
      allowRecovery: boolean) {
      if (!scope.views.has(view)) throw new Error('This handoff review has been released');
      const sequence = ++scope.sequence[kind];
      const refusalAtStart = scope.refusalRevision;
      const consumedAtStart = scope.consumed;
      const purchaseAtStart = scope.purchaseRevision;
      const lossAtStart = scope.lossRevision;
      let settle!: () => void;
      const settled = new Promise<void>(resolve => { settle = resolve; });
      const operation: Operation = { kind, settled };
      scope.pending.add(operation);
      notify();
      let acceptedRevision: number | undefined;
      let ids: PurchaseIds = {};
      let observedOpen = false;
      let receipt: 'processing' | 'finalised' | 'closed' | undefined;
      let verifiedClosedReceipt = false;
      let rejectedAcceptance = false;

      function refuse(refusal: Refusal) {
        const supersedes = !scope.refusal || refusalPriority[refusal] >= refusalPriority[scope.refusal];
        if (supersedes) scope.refusal = refusal;
        // A lost purchase invalidates earlier inspections even under a stronger refusal.
        if (refusal === 'purchase-lost') scope.lossRevision++;
        if (supersedes || refusal === 'purchase-lost') scope.refusalRevision++;
      }

      function refuseBinding(recoverable: boolean) {
        scope.bindingReceiptRequired = true;
        delete scope.closedAtLossRevision;
        refuse(recoverable ? 'binding' : 'terminal');
        if (scope.refusal === 'binding') scope.recoverable = true;
      }

      function rememberConsumption() {
        scope.consumed = true;
        scope.ids.order_id ??= ids.order_id;
        scope.ids.transaction_id ??= ids.transaction_id;
      }

      function finish(outcome: Outcome<T>) {
        if (!scope.pending.delete(operation)) return;
        try {
          // A purchase that settles under a refusal invalidates inspections already in flight.
          if (kind === 'purchase' && scope.refusal) scope.refusalRevision++;
          if ('refusal' in outcome) {
            if (outcome.refusal === 'binding-changed') {
              // The backend uses this refusal for both concurrent consumption and a parent change.
              refuseBinding(kind === 'inspection' && !consumedAtStart
                && (scope.hasObservedOpen || scope.recoverable));
            } else if (outcome.refusal === 'binding-terminal') {
              refuseBinding(false);
            } else if (outcome.refusal === 'retry') {
              refuse('transient');
            } else {
              let refusal: Refusal = outcome.refusal;
              if (kind === 'purchase') {
                if (refusal === 'transient') refusal = 'purchase-lost';
                if (refusal === 'gate') {
                  refusal = 'purchase-gate';
                  scope.bindingReceiptRequired ||= scope.consumed;
                  // A sibling may have recorded closure while the purchase was pending.
                  delete scope.closedAtLossRevision;
                }
              }
              refuse(refusal);
            }
            return;
          }

          const observation = getObservation(outcome.facts);
          if (observation?.status === 'open' && Date.parse(observation.expires_at) <= Date.now()) {
            refuse(scope.recoverable || hasPurchaseClaim() ? 'transient' : 'terminal');
            return;
          }
          const terms = observation && observationTerms(observation);
          observedOpen = observation?.status === 'open';
          const { order_id, transaction_id } = outcome.facts;
          ids = { order_id, transaction_id };
          receipt = outcome.receipt;
          const purchasePending = [...scope.pending].some(other => other.kind === 'purchase');
          const fresh = allowRecovery && isCurrent() && refusalAtStart === scope.refusalRevision && !purchasePending;
          const consumed = observation?.status === 'consumed';
          const boundReceipt = consumed && !!order_id && !!transaction_id;
          const matchingTerms = !terms || !scope.terms?.some((fact, index) => fact !== terms[index]);
          const matchingIds = matchesIds(scope.ids, ids);
          const savedClaim = observation && scope.savedAcceptances.size > 0 && !scope.acceptance;
          if (savedClaim) {
            const saved = scope.savedAcceptances.get(checkoutReplayKey(buyerId, observation.listing_id, observation.version_id, handoffToken));
            if (!saved || saved.accept_license_sha256 !== observation.license_sha256
              || saved.accept_covenant_sha256 !== observation.covenant_sha256
              || (saved.accept_rider_sha256 ?? null) !== observation.rider_sha256) return;
          }
          // A sibling receipt can constrain a refused purchase even when it cannot recover it.
          if (consumed && (scope.refusal === 'purchase-gate' || (savedClaim && scope.refusal === 'binding'))) {
            scope.bindingReceiptRequired = true;
            if (matchingTerms && matchingIds) {
              scope.terms ??= terms;
              rememberConsumption();
            }
          }
          // A late receipt cannot retire a claim that a newer inspection has already reconciled.
          if (receipt && (lossAtStart !== scope.lossRevision
            || (!scope.refusal && refusalAtStart !== scope.refusalRevision))) return;
          if (!matchingIds
            || (observedOpen && scope.consumed)
            || !matchingTerms) {
            const conflictingIds = (!!order_id && !!scope.ids.order_id && order_id !== scope.ids.order_id)
              || (!!transaction_id && !!scope.ids.transaction_id && transaction_id !== scope.ids.transaction_id);
            // A stale receipt or one that merely omits an identifier cannot establish a conflict.
            if (receipt && fresh && matchingTerms && conflictingIds && scope.refusal === 'binding') {
              refuseBinding(false);
            } else {
              if (consumed && purchasePending && (!matchingTerms || conflictingIds)) scope.bindingReceiptRequired = true;
              refuse('transient');
            }
            return;
          }
          if (!scope.terms && !terms) return;
          const needsBoundReceipt = scope.bindingReceiptRequired || scope.refusal === 'purchase-lost'
            || scope.reconciledLossRevision !== scope.lossRevision;
          if (consumed && receipt === 'closed' && isCurrent()
            && (!needsBoundReceipt || (fresh && boundReceipt))) {
            verifiedClosedReceipt = true;
            scope.closedAtLossRevision = scope.lossRevision;
            scope.reconciledLossRevision = scope.lossRevision;
            scope.terms ??= terms;
            rememberConsumption();
          }
          if (scope.refusal === 'terminal') return;

          // A receipt already in flight at a refusal cannot revalidate the claim.
          if (scope.refusal && observation) {
            const finalised = receipt === 'finalised' || receipt === 'closed';
            const reopens = observedOpen && !scope.pending.size && canRecoverOpen(allowRecovery);
            if (!fresh
              || (observedOpen && !reopens)
              || (receipt === 'finalised' && !order_id)
              || (scope.refusal === 'receipt' && !finalised)
              || (needsBoundReceipt && !boundReceipt && !reopens)) return;
            if (reopens && scope.refusal === 'purchase-gate') {
              scope.recoverable = false;
              rejectedAcceptance = true;
            }
            if (finalised) scope.orderOnly = true;
            scope.reconciledLossRevision = scope.lossRevision;
            scope.bindingReceiptRequired = false;
            delete scope.refusal;
            scope.refusalRevision++;
          }
          scope.terms ??= terms;
          scope.hasObservedOpen ||= observedOpen;
          if (!observation || consumed) rememberConsumption();
          if (receipt && receipt !== 'closed' && scope.closedAtLossRevision !== scope.lossRevision) scope.recoverable = true;
          if (kind === 'purchase') scope.purchaseRevision++;
          if (!scope.refusal) acceptedRevision = scope.refusalRevision;
        } finally {
          settle();
          cleanup();
          notify();
        }
      }

      const isCurrent = () => scope.views.has(view) && sequence === scope.sequence[kind];
      function access() {
        if (!isCurrent() || scope.pending.size || !matchesIds(scope.ids, ids)) return;
        if (verifiedClosedReceipt && lossAtStart === scope.lossRevision && hasSettledClosure()) return 'order';
        if (scope.refusal || acceptedRevision !== scope.refusalRevision || hasSettledClosure()) return;
        if ((receipt === 'processing' && purchaseAtStart !== scope.purchaseRevision)
          || (observedOpen && (scope.consumed || scope.recoverable))) return;
        if (scope.orderOnly) return receipt === 'finalised' ? 'order' : undefined;
        return 'checkout';
      }

      // Check synchronously before permitting a retry, receipt link, or navigation.
      return { finish, isCurrent, access, canUseResult: () => access() === 'checkout',
        rejectedAcceptance: () => rejectedAcceptance };
    }

    return {
      // The final owner can retire replay after its request settles, even after unmount.
      setRecoverableClaim: (recoverable: boolean) => {
        if (scopes.get(key) !== scope
          || (recoverable ? !scope.views.has(view) : scope.claimView !== view)) return false;
        if (recoverable) scope.claimView = view;
        scope.recoverable = recoverable;
        cleanup();
        return true;
      },
      beginInspection: (allowRecovery = true) =>
        begin<HandoffObservation>('inspection', facts => facts, allowRecovery),
      beginPurchase(acceptance?: LicenseAcceptanceFields) {
        if (acceptance && scope.views.has(view)) {
          scope.claimView = view;
          scope.recoverable = true;
          scope.acceptance ??= { ...acceptance };
        }
        return begin<PurchaseIds>('purchase', () => undefined, false);
      },
      restoreSavedClaims(replays: Map<string, LicenseAcceptanceFields>) {
        if (!replays.size || scope.refusal === 'terminal') return;
        for (const [key, acceptance] of replays) {
          if (!scope.savedAcceptances.has(key)) scope.savedAcceptances.set(key, acceptance);
        }
        scope.recoverable = true;
      },
      getAcceptance: (key: string) => scope.acceptance ?? scope.savedAcceptances.get(key),
      retireAcceptance: () => {
        delete scope.acceptance;
        scope.savedAcceptances.clear();
      },
      canInspectOpen: (explicit: boolean) => (!scope.refusal && !scope.recoverable && !hasPurchaseClaim()) || canRecoverOpen(explicit),
      isActive: () => scope.views.has(view),
      hasRecoverableClaim: () => scope.recoverable,
      hasPurchaseClaim,
      hasClosedReceipt: () => hasSettledClosure() && (!scopes.has(key) || scopes.get(key) === scope),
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
        if (!scope.views.delete(view)) return;
        if (scope.claimView === view) scope.claimView = [...scope.views].at(-1) ?? view;
        cleanup();
      },
    };
  }

  return { openReview };
}
