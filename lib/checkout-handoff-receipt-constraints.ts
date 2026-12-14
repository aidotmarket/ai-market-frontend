import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { CheckoutHandoff } from '@/api/checkout';

type Terms = Pick<CheckoutHandoff, 'handoff_id' | 'listing_id' | 'version_id' | 'price_cents'
  | 'currency' | 'license_sha256' | 'covenant_sha256' | 'rider_sha256'>;
type Receipt = Pick<CheckoutHandoff, 'order_id' | 'transaction_id' | 'checkout_url'>;
type Action = 'payment' | 'retry';
type Restriction = 'blocked' | 'order-only' | 'none';
type Check = (action: Action) => Restriction;
type ReceiptStorage = Pick<Storage, 'getItem' | 'setItem'>;

const dispositions = ['open', 'consumed', 'settled', 'non-payable'] as const;
type Disposition = typeof dispositions[number];
interface Evidence {
  terms: string;
  order: string | null;
  transaction: string | null;
  disposition: Disposition;
}

const digestPattern = /^[a-f0-9]{64}$/;
const blocked: Check = () => 'blocked';
const unavailableScopes = new WeakMap<ReceiptStorage, Set<string>>();

function digest(value: unknown): string {
  return bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(value))));
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && value !== '.' && value !== '..';
}

function isDigest(value: unknown): value is string {
  return typeof value === 'string' && digestPattern.test(value);
}

function readEvidence(raw: string | null): Evidence | null {
  if (raw === null) return null;
  const saved = JSON.parse(raw);
  if (!saved || Object.keys(saved).length !== 4 || !isDigest(saved.terms) || !(saved.order === null || isDigest(saved.order))
    || !(saved.transaction === null || isDigest(saved.transaction)) || !dispositions.includes(saved.disposition)) {
    throw new Error('Invalid handoff receipt constraints');
  }
  const { terms, order, transaction, disposition } = saved;
  return { terms, order, transaction, disposition };
}

function captureEvidence(terms: Terms, receipt: Receipt, disposition: Disposition): Evidence | undefined {
  const { handoff_id, listing_id, version_id, price_cents, currency, license_sha256, covenant_sha256, rider_sha256 } = terms;
  const { order_id, transaction_id } = receipt;
  if (![handoff_id, listing_id, version_id].every(validId) || !Number.isSafeInteger(price_cents) || price_cents < 0
    || typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)
    || !isDigest(license_sha256) || !isDigest(covenant_sha256) || (rider_sha256 !== null && !isDigest(rider_sha256))
    || (order_id !== undefined && !validId(order_id)) || (transaction_id !== undefined && !validId(transaction_id))) return;
  return {
    terms: digest([handoff_id, listing_id, version_id, price_cents, currency, license_sha256, covenant_sha256, rider_sha256]),
    order: order_id === undefined ? null : digest(order_id),
    transaction: transaction_id === undefined ? null : digest(transaction_id),
    disposition,
  };
}

function conflicts(known: Evidence, observed: Evidence): boolean {
  return known.terms !== observed.terms
    || (known.order !== null && observed.order !== null && known.order !== observed.order)
    || (known.transaction !== null && observed.transaction !== null && known.transaction !== observed.transaction);
}

function inspectionDisposition(facts: CheckoutHandoff): Disposition {
  if (facts.status !== 'consumed') return 'open';
  switch (facts.checkout_status) {
    case 'failed':
    case 'refunded':
    case 'payment_conflict':
      return 'non-payable';
    case 'finalised':
      return facts.checkout_url === null ? 'non-payable' : 'settled';
    default:
      return 'consumed';
  }
}

/**
 * Records receipt constraints from successful handoff responses. Call the returned check at the
 * point of use while the response is still current. The caller owns request ordering, acceptance,
 * server-result validation, and authorization. A check of 'none' only means no receipt objection.
 */
export function createHandoffReceiptConstraints(buyerId: string, handoffToken: string, storage?: ReceiptStorage) {
  if (!buyerId || !handoffToken) throw new Error('A buyer and handoff token are required');
  const key = `checkout-handoff-receipt:v1:${digest([buyerId, handoffToken])}`;

  function observe(observed: Evidence | undefined, source: 'inspection' | 'purchase'): Check {
    if (!observed) return blocked;
    let session: ReceiptStorage | undefined;
    try {
      const currentStorage = storage ?? globalThis.sessionStorage;
      session = currentStorage;
      if (unavailableScopes.get(currentStorage)?.has(key)) return blocked;
      const known = readEvidence(currentStorage.getItem(key));
      if (known ? conflicts(known, observed) : source === 'purchase') return blocked;
      const saved: Evidence = {
        terms: observed.terms,
        order: known?.order ?? observed.order,
        transaction: known?.transaction ?? observed.transaction,
        disposition: known && dispositions.indexOf(known.disposition) > dispositions.indexOf(observed.disposition)
          ? known.disposition : observed.disposition,
      };
      if (JSON.stringify(known) !== JSON.stringify(saved)) {
        currentStorage.setItem(key, JSON.stringify(saved));
      }

      return action => {
        try {
          if (unavailableScopes.get(currentStorage)?.has(key)) return 'blocked';
          const latest = readEvidence(currentStorage.getItem(key));
          if (!latest || latest.terms !== observed.terms
            || (latest.order !== null && latest.order !== observed.order)
            || (latest.transaction !== null && latest.transaction !== observed.transaction)
            || (observed.disposition === 'open' && latest.disposition !== 'open')) return 'blocked';
          if (latest.disposition === 'non-payable') return observed.order && observed.transaction ? 'order-only' : 'blocked';
          if (action === 'retry') return latest.disposition === 'settled' ? 'blocked' : 'none';
          return observed.disposition === 'settled' && observed.order && observed.transaction ? 'none' : 'blocked';
        } catch {
          return 'blocked';
        }
      };
    } catch {
      // A sibling must also fail closed when an observation could not be reconciled with storage.
      if (session) {
        const failed = unavailableScopes.get(session) ?? new Set<string>();
        failed.add(key);
        unavailableScopes.set(session, failed);
      }
      return blocked;
    }
  }

  return {
    observeInspection(facts: CheckoutHandoff): Check {
      const check = observe(captureEvidence(facts, facts, inspectionDisposition(facts)), 'inspection');
      return facts.status === 'open' || facts.status === 'consumed' ? check : blocked;
    },
    // POST has no terms of its own. Supply the inspected terms captured when the request began.
    observePurchase(capturedTerms: Terms, receipt: Receipt): Check {
      const complete = validId(receipt.order_id) && validId(receipt.transaction_id);
      let disposition: Disposition = 'consumed';
      if (complete) disposition = receipt.checkout_url === null ? 'non-payable' : 'settled';
      const check = observe(captureEvidence(capturedTerms, receipt, disposition), 'purchase');
      return complete ? check : blocked;
    },
  };
}
