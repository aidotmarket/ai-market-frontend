import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { CheckoutHandoff } from '@/api/checkout';
import type { LicenseAcceptanceFields } from '@/types';
import { paymentUrl } from './checkout-domain';

type PurchaseIds = Pick<CheckoutHandoff, 'order_id' | 'transaction_id'>;
type PurchaseReceipt = PurchaseIds & Pick<CheckoutHandoff, 'checkout_url'>;
type Refusal = 'transient' | 'correctable' | 'purchase-lost' | 'binding' | 'terminal';
type Outcome<T> = { facts: T } | { refusal: Refusal | 'binding-changed' };
type Access = 'checkout' | 'order' | 'expired' | 'unresolved';

export interface HandoffAcceptance {
  listingId: string;
  versionId: string;
  acceptance: LicenseAcceptanceFields;
}

function observationTerms(facts: CheckoutHandoff) {
  return [facts.handoff_id, facts.listing_id, facts.version_id, facts.price_cents, facts.currency,
    facts.license_sha256, facts.covenant_sha256, facts.rider_sha256];
}

function acceptanceBinding({ listingId, versionId, acceptance }: HandoffAcceptance) {
  return {
    listing_id: listingId,
    version_id: versionId,
    license_sha256: acceptance.accept_license_sha256,
    covenant_sha256: acceptance.accept_covenant_sha256,
    rider_sha256: acceptance.accept_rider_sha256 ?? null,
  };
}

type AcceptanceBinding = ReturnType<typeof acceptanceBinding>;

function matchesBinding(binding: AcceptanceBinding, facts: CheckoutHandoff) {
  return (Object.keys(binding) as (keyof AcceptanceBinding)[]).every(field => binding[field] === facts[field]);
}

function matchesIds(known: PurchaseIds, candidate: PurchaseIds, allowMissing = false): boolean {
  return (['order_id', 'transaction_id'] as const).every(field => {
    const id = candidate[field];
    // Dot segments would resolve outside the order route.
    if (id !== undefined && (typeof id !== 'string' || !id.trim() || id === '.' || id === '..')) return false;
    return known[field] === undefined || id === known[field] || (allowMissing && id === undefined);
  });
}

function completedAccess(receipt: PurchaseReceipt) {
  if (!receipt.order_id || !receipt.transaction_id) return;
  if (receipt.checkout_url === null) return 'order';
  if (paymentUrl(receipt.checkout_url)) return 'checkout';
}

export function matchesHandoffAcceptance(saved: HandoffAcceptance, facts: CheckoutHandoff) {
  return matchesBinding(acceptanceBinding(saved), facts);
}

interface Scope {
  listeners: Set<() => void>;
  revision: number;
  pending?: 'inspection' | 'purchase';
  purchaseInterrupted: boolean;
  terms?: ReturnType<typeof observationTerms>;
  binding?: AcceptanceBinding;
  consumed: boolean;
  closed?: CheckoutHandoff['checkout_status'];
  ids: PurchaseIds;
  refusal?: Refusal;
  nonPayable: boolean;
  acceptance?: HandoffAcceptance;
}

const refusalPriority = { transient: 1, correctable: 2, 'purchase-lost': 3, binding: 4, terminal: 5 };

/** Coordinates a buyer's handoff in this page lifetime. Receipts and payment URLs stay with their views. */
export function createHandoffOperationTracker() {
  const scopes = new Map<string, Scope>();

  function openReview(buyerId: string, handoffToken: string, notify: () => void = () => {}) {
    if (!buyerId || !handoffToken) throw new Error('A buyer and handoff token are required');
    const key = bytesToHex(sha256(new TextEncoder().encode(JSON.stringify([buyerId, handoffToken]))));
    const scope: Scope = scopes.get(key) ?? {
      listeners: new Set(), revision: 0, purchaseInterrupted: false, consumed: false,
      ids: {}, nonPayable: false,
    };
    scopes.set(key, scope);
    const listener = () => notify();
    let active = true;
    let latestInspection: { result: () => Access | undefined } | undefined;
    scope.listeners.add(listener);

    function publish() {
      scope.listeners.forEach(callback => callback());
    }

    function refuse(refusal: Refusal) {
      if (!scope.refusal || refusalPriority[refusal] >= refusalPriority[scope.refusal]) scope.refusal = refusal;
      if (scope.refusal === 'terminal' || scope.refusal === 'correctable') delete scope.acceptance;
    }

    function begin(kind: 'inspection' | 'purchase') {
      if (!active || scope.pending) {
        if (active && kind === 'inspection' && scope.pending === 'purchase') scope.purchaseInterrupted = true;
        return;
      }
      const revision = ++scope.revision;
      scope.pending = kind;
      scope.purchaseInterrupted = false;
      publish();
      let access: Access | undefined;

      return {
        finish(settle: () => Access | undefined) {
          if (scope.revision !== revision || scope.pending !== kind) return;
          try {
            access = settle();
            return access;
          } finally {
            delete scope.pending;
            publish();
          }
        },
        result: () => active && scope.revision === revision && !scope.pending ? access : undefined,
      };
    }

    return {
      isBusy: () => !!scope.pending,
      revision: () => scope.revision,
      needsExplicitCheck: () => !!scope.refusal,
      getRefusal: () => scope.refusal,
      getAcceptance: () => scope.acceptance,
      beginInspection() {
        const operation = begin('inspection');
        if (!operation) return;
        const inspection = {
          result: operation.result,
          finish(outcome: Outcome<CheckoutHandoff>, saved?: HandoffAcceptance) {
            return operation.finish(() => {
              if (saved && !scope.closed && scope.refusal !== 'terminal' && scope.refusal !== 'correctable') {
                scope.binding ??= acceptanceBinding(saved);
                scope.acceptance ??= saved;
              }
              if ('refusal' in outcome) {
                const ambiguousBinding = !scope.consumed && !!(scope.terms || scope.binding);
                if (outcome.refusal === 'binding-changed') refuse(ambiguousBinding ? 'binding' : 'terminal');
                // Only a refused POST can establish that this acceptance did not start a purchase.
                else refuse(outcome.refusal === 'correctable' ? 'transient' : outcome.refusal);
                return;
              }

              const facts = outcome.facts;
              const terms = observationTerms(facts);
              const expired = facts.status === 'expired' || facts.status === 'superseded'
                || (facts.status === 'open' && Date.parse(facts.expires_at) <= Date.now());
              const consumed = facts.status === 'consumed';
              const terminalReceipt = consumed && ['finalised', 'failed', 'refunded', 'payment_conflict'].includes(facts.checkout_status ?? '');
              const bound = !!facts.order_id && !!facts.transaction_id;
              const orderAfterClosure = scope.nonPayable && consumed && bound;
              if (scope.terms?.some((fact, index) => fact !== terms[index])
                || (scope.binding && !matchesBinding(scope.binding, facts))
                || !matchesIds(scope.ids, facts, expired)
                || (!expired && ((scope.consumed && !consumed) || (scope.closed && !terminalReceipt && !orderAfterClosure)))
                || (scope.closed && scope.closed !== 'finalised' && facts.checkout_status === 'finalised')) {
                refuse('transient');
                return;
              }

              scope.terms ??= terms;
              scope.ids.order_id ??= facts.order_id;
              scope.ids.transaction_id ??= facts.transaction_id;

              // A temporary expiry response can coexist with a reserved order. Keep the claim for reconciliation.
              if (expired) {
                if (scope.acceptance) refuse('purchase-lost');
                return 'expired';
              }

              scope.consumed ||= consumed;

              const refusal = scope.refusal;
              const needsBound = refusal === 'binding' || refusal === 'purchase-lost'
                || (consumed && (!!scope.acceptance || !!refusal));
              if ((needsBound && (!consumed || !bound))
                || (!consumed && scope.acceptance)) {
                if (scope.acceptance) refuse('purchase-lost');
                return 'unresolved';
              }
              const completion = terminalReceipt && facts.checkout_status === 'finalised' ? completedAccess(facts) : undefined;
              const nonPayableReceipt = completion === 'order';
              if (refusal === 'terminal' && ((!terminalReceipt && !orderAfterClosure) || !bound
                || (facts.checkout_status === 'finalised' && !nonPayableReceipt && !scope.nonPayable))) return;

              scope.nonPayable ||= nonPayableReceipt;
              if (terminalReceipt && bound) {
                scope.closed = facts.checkout_status;
                delete scope.acceptance;
              }
              if (refusal !== 'terminal') delete scope.refusal;
              return refusal === 'terminal' || scope.nonPayable || (terminalReceipt && completion !== 'checkout') ? 'order' : 'checkout';
            });
          },
        };
        latestInspection = inspection;
        return inspection;
      },
      beginPurchase(source: { result: () => Access | undefined }, acceptance: HandoffAcceptance) {
        if (source !== latestInspection || source.result() !== 'checkout' || scope.closed) return;
        const operation = begin('purchase');
        if (!operation) return;
        scope.acceptance = acceptance;
        return {
          result: operation.result,
          finish(outcome: Outcome<PurchaseReceipt>) {
            operation.finish(() => {
              if ('refusal' in outcome) {
                const refusal = outcome.refusal;
                if (refusal === 'binding-changed') refuse(scope.consumed ? 'terminal' : 'binding');
                else if (refusal === 'terminal') refuse('terminal');
                else if (refusal === 'correctable' && !scope.consumed) refuse('correctable');
                else refuse('purchase-lost');
                return;
              }
              if (!matchesIds(scope.ids, outcome.facts)) {
                refuse('purchase-lost');
                return;
              }
              scope.ids.order_id ??= outcome.facts.order_id;
              scope.ids.transaction_id ??= outcome.facts.transaction_id;
              const completion = completedAccess(outcome.facts);
              if (!completion) {
                refuse('purchase-lost');
                return;
              }
              // A successful POST already settles the claim, even when its view cannot leave.
              scope.consumed = true;
              scope.closed = 'finalised';
              scope.nonPayable ||= completion === 'order';
              delete scope.acceptance;
              if (!active || scope.purchaseInterrupted) {
                refuse('transient');
                return;
              }
              return completion;
            });
          },
        };
      },
      release() {
        active = false;
        scope.listeners.delete(listener);
      },
    };
  }

  return { openReview };
}

export const handoffOperationTracker = createHandoffOperationTracker();
