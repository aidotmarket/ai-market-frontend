import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { CheckoutHandoff } from '@/api/checkout';
import type { LicenseAcceptanceFields } from '@/types';
import { createHandoffReceiptConstraints } from './checkout-handoff-receipt-constraints';

type Constraints = ReturnType<typeof createHandoffReceiptConstraints>;
type Inspection = NonNullable<ReturnType<Constraints['beginInspection']>>;
type Purchase = NonNullable<ReturnType<Constraints['beginPurchase']>>;
type Check = ReturnType<Inspection['observe']>;
type Receipt = Parameters<Purchase['observe']>[0];
const blocked: Check = () => 'blocked';

interface InspectionResult {
  check: Check;
}

interface Scope {
  constraints: Constraints;
  busy: boolean;
  revision: number;
  listeners: Set<() => void>;
}

export function matchesHandoffAcceptance(facts: CheckoutHandoff, acceptance: LicenseAcceptanceFields) {
  return acceptance.accept_license_sha256 === facts.license_sha256
    && acceptance.accept_covenant_sha256 === facts.covenant_sha256
    && (acceptance.accept_rider_sha256 ?? null) === facts.rider_sha256;
}

/** One owner serializes receipt-producing requests for a buyer and handoff, even during departure. */
export function createHandoffOperationTracker() {
  const scopes = new Map<string, Scope>();

  function openReview(buyerId: string, token: string, notify: () => void = () => {}) {
    const key = bytesToHex(sha256(new TextEncoder().encode(JSON.stringify([buyerId, token]))));
    const scope = scopes.get(key) ?? {
      constraints: createHandoffReceiptConstraints(buyerId, token),
      busy: false,
      revision: 0,
      listeners: new Set<() => void>(),
    };
    scopes.set(key, scope);
    const listener = () => notify();
    scope.listeners.add(listener);
    let active = true;
    let latest: { facts: CheckoutHandoff; result: InspectionResult } | undefined;

    function forView(check: Check): Check {
      const revision = scope.revision;
      return action => active && !scope.busy && scope.revision === revision ? check(action) : 'blocked';
    }

    function publish() {
      scope.listeners.forEach(callback => callback());
    }

    function own<T>(begin: () => T | undefined) {
      if (!active || scope.busy) return;
      const operation = begin();
      if (!operation) return;
      scope.busy = true;
      scope.revision++;
      publish();
      let finished = false;
      return {
        operation,
        finish(settle: () => void) {
          if (finished) return;
          finished = true;
          try {
            settle();
          } finally {
            scope.busy = false;
            publish();
          }
        },
      };
    }

    return {
      isActive: () => active,
      status: () => scope.busy ? 'busy' as const : scope.constraints.status(),
      beginInspection(explicit = false) {
        if (!active || scope.busy) return;
        const status = scope.constraints.status();
        if (status === 'reconcile' || (!explicit && (status === 'recheck' || status === 'purchase-recheck' || status === 'binding-recheck'))) return;
        const owner = own(scope.constraints.beginInspection);
        if (!owner) return;
        let resultCheck = blocked;
        const result: InspectionResult = { check: forView(action => resultCheck(action)) };
        return {
          result,
          observe(facts: CheckoutHandoff, hasSavedClaim: boolean) {
            owner.finish(() => {
              resultCheck = owner.operation.observe(facts, hasSavedClaim);
              // Only this inspection can authorize the next purchase in this view.
              latest = { facts, result };
            });
            return resultCheck('payment') !== 'blocked' || resultCheck('retry') === 'order-only';
          },
          markUncertain() {
            owner.finish(owner.operation.markUncertain);
          },
          markUnresolved() {
            owner.finish(owner.operation.markUnresolved);
          },
          markBindingRefused() {
            owner.finish(owner.operation.markBindingRefused);
          },
        };
      },
      beginPurchase(source: InspectionResult, acceptance: LicenseAcceptanceFields) {
        const inspected = latest;
        if (!inspected || inspected.result !== source || source.check('retry') !== 'none') return;
        const { facts } = inspected;
        const open = facts.status === 'open' && Date.parse(facts.expires_at) > Date.now();
        const processing = facts.status === 'consumed' && !!facts.order_id && !!facts.transaction_id
          && (facts.checkout_status === 'reserved' || facts.checkout_status === 'provider_unknown');
        if ((!open && !processing) || !matchesHandoffAcceptance(facts, acceptance)) return;
        const owner = own(() => scope.constraints.beginPurchase(facts));
        if (!owner) return;
        let check = blocked;
        return {
          check: forView(action => check(action)),
          observe(receipt: Receipt) {
            owner.finish(() => { check = owner.operation.observe(receipt); });
            return check('payment') !== 'blocked';
          },
          markUncertain() {
            owner.finish(owner.operation.markUncertain);
          },
          markUnresolved() {
            owner.finish(owner.operation.markUnresolved);
          },
          rejectOpenPurchase() {
            let result: InspectionResult | undefined;
            owner.finish(() => {
              const restored = owner.operation.rejectOpenPurchase();
              if (restored('retry') !== 'none') return;
              result = { check: forView(restored) };
              latest = { facts, result };
            });
            return result;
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
