import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { CheckoutHandoff } from '@/api/checkout';
import { paymentUrl } from './checkout-domain';

type Terms = Pick<CheckoutHandoff, 'handoff_id' | 'listing_id' | 'version_id' | 'price_cents'
  | 'currency' | 'license_sha256' | 'covenant_sha256' | 'rider_sha256'>;
type Receipt = Pick<CheckoutHandoff, 'order_id' | 'transaction_id' | 'checkout_url'>;
type Action = 'payment' | 'retry' | 'order' | 'review';
type Restriction = 'blocked' | 'order-only' | 'none';
type Check = (action: Action) => Restriction;
type ReceiptStorage = Pick<Storage, 'getItem' | 'setItem'>;
type Source = 'inspection' | 'purchase';

const dispositions = ['open', 'closed', 'consumed', 'settled', 'non-payable'] as const;
type Disposition = typeof dispositions[number];
interface Evidence {
  terms: string;
  order: string | null;
  transaction: string | null;
  disposition: Disposition;
}

const recordStates = ['ready', 'pending', 'inspection-uncertain', 'purchase-uncertain', 'binding-refused', 'reconciliation'] as const;
type RecordState = typeof recordStates[number];
interface SessionRecord {
  revision: string;
  state: RecordState;
  evidence: Evidence | null;
}

const digestPattern = /^[a-f0-9]{64}$/;
const blocked: Check = () => 'blocked';
const unavailableScopes = new Set<string>();
const activeScopes = new Set<string>();

function digest(value: unknown): string {
  return bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(value))));
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && value !== '.' && value !== '..';
}

function isDigest(value: unknown): value is string {
  return typeof value === 'string' && digestPattern.test(value);
}

function readRecord(raw: string | null): SessionRecord | null {
  if (raw === null) return null;
  const record = JSON.parse(raw);
  const evidence = record?.evidence;
  if (!record || Object.keys(record).length !== 3 || !isDigest(record.revision) || !recordStates.includes(record.state)
    || (evidence === null ? record.state === 'ready' || record.state === 'binding-refused'
      : !evidence || Object.keys(evidence).length !== 4 || !isDigest(evidence.terms)
        || !(evidence.order === null || isDigest(evidence.order))
        || !(evidence.transaction === null || isDigest(evidence.transaction))
        || !dispositions.includes(evidence.disposition))) {
    throw new Error('Invalid handoff receipt constraints');
  }
  return record;
}

function captureTerms(terms: Terms): string | undefined {
  const { handoff_id, listing_id, version_id, price_cents, currency, license_sha256, covenant_sha256, rider_sha256 } = terms;
  if (![handoff_id, listing_id, version_id].every(validId) || !Number.isSafeInteger(price_cents) || price_cents < 0
    || typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)
    || !isDigest(license_sha256) || !isDigest(covenant_sha256) || (rider_sha256 !== null && !isDigest(rider_sha256))) return;
  return digest([handoff_id, listing_id, version_id, price_cents, currency, license_sha256, covenant_sha256, rider_sha256]);
}

function captureEvidence(terms: string | undefined, receipt: Receipt, disposition: Disposition): Evidence | undefined {
  const { order_id, transaction_id } = receipt;
  if (!terms || (order_id !== undefined && !validId(order_id)) || (transaction_id !== undefined && !validId(transaction_id))) return;
  return {
    terms,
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

function receiptDisposition(url: Receipt['checkout_url']): Disposition | undefined {
  if (url === null) return 'non-payable';
  if (paymentUrl(url)) return 'settled';
}

function inspectionDisposition(facts: CheckoutHandoff): Disposition | undefined {
  if (facts.status !== 'consumed') {
    if (facts.checkout_status !== undefined || facts.order_id !== undefined
      || facts.transaction_id !== undefined || facts.checkout_url !== undefined) return;
    if (facts.status === 'expired' || facts.status === 'superseded') return 'closed';
    if (facts.status === 'open') return 'open';
    return;
  }
  switch (facts.checkout_status) {
    case 'failed':
    case 'refunded':
    case 'payment_conflict':
      return 'non-payable';
    case 'finalised':
      return receiptDisposition(facts.checkout_url);
    case 'reserved':
    case 'provider_unknown':
      return 'consumed';
  }
}

function restriction(saved: Evidence, observed: Evidence, action: Action): Restriction {
  if (action === 'review') return 'none';
  if (saved.disposition === 'non-payable') return observed.order && observed.transaction ? 'order-only' : 'blocked';
  if (action === 'order') return observed.order && observed.transaction && observed.disposition !== 'open'
    && observed.disposition !== 'closed' ? 'none' : 'blocked';
  if (action === 'retry') return saved.disposition === 'settled' || saved.disposition === 'closed' ? 'blocked' : 'none';
  return observed.disposition === 'settled' && observed.order && observed.transaction ? 'none' : 'blocked';
}

/**
 * Begin before each receipt-producing request. An undefined begin blocks the request. Check the
 * current receipt's retry restriction before beginning a replay. Complete each started operation
 * with observe, or markUncertain for an ordinary request failure with no observed terminal or
 * identity facts. Mark terminal errors without usable receipt facts as unresolved.
 * A fresh matching inspection can resolve ordinary uncertainty. A binding refusal during inspection
 * of a previously open handoff requires a matching consumed receipt. After consumption it requires
 * reconciliation. A surviving pending record (after a
 * failed receipt write or a reload mid-request) requires authoritative reconciliation outside this
 * helper. Legacy and unreadable records also require reconciliation.
 *
 * This guarantee requires the same intact session store and use of this protocol for every receipt.
 * A cleared or replaced store after reload is indistinguishable from a new session. The server
 * remains authoritative across lost storage, other tabs/devices, and requests outside this protocol.
 * The caller owns authorization, acceptance, and server-result validation. Use the returned check
 * at the point of use. 'none' only means there is no receipt objection.
 */
export function createHandoffReceiptConstraints(buyerId: string, handoffToken: string, storage?: ReceiptStorage) {
  if (!buyerId || !handoffToken) throw new Error('A buyer and handoff token are required');
  const key = `checkout-handoff-receipt:v1:${digest([buyerId, handoffToken])}`;
  const session = () => storage ?? globalThis.sessionStorage;
  let recorded = false;

  function read(currentStorage: ReceiptStorage) {
    const record = readRecord(currentStorage.getItem(key));
    if (!record && recorded) throw new Error('Handoff receipt record disappeared');
    recorded ||= !!record;
    return record;
  }

  function begin(source: Source, purchaseTerms?: string) {
    if (unavailableScopes.has(key) || activeScopes.has(key)) return;
    try {
      const currentStorage = session();
      const previous = read(currentStorage);
      const known = previous?.evidence ?? null;
      if (previous?.state === 'pending' || previous?.state === 'reconciliation') return;
      if (source === 'purchase' && (previous?.state !== 'ready' || known?.terms !== purchaseTerms)) return;
      const revision = digest(globalThis.crypto.randomUUID());
      const serialize = (state: RecordState, evidence: Evidence | null) => JSON.stringify({ revision, state, evidence });
      const pending = serialize('pending', known);
      currentStorage.setItem(key, pending);
      if (currentStorage.getItem(key) !== pending) throw new Error('Handoff receipt operation was not recorded');
      recorded = true;
      activeScopes.add(key);
      let finished = false;

      function finish(state: RecordState | undefined, evidence: Evidence | null): string | undefined {
        if (finished) return;
        finished = true;
        activeScopes.delete(key);
        if (unavailableScopes.has(key)) return;
        try {
          const currentStorage = session();
          if (!state || currentStorage.getItem(key) !== pending) {
            unavailableScopes.add(key);
            return;
          }
          const saved = serialize(state, evidence);
          currentStorage.setItem(key, saved);
          if (currentStorage.getItem(key) !== saved) throw new Error('Handoff receipt result was not recorded');
          return saved;
        } catch {
          unavailableScopes.add(key);
        }
      }

      const uncertainty = previous?.state === 'binding-refused' ? 'binding-refused'
        : source === 'purchase' || previous?.state === 'purchase-uncertain' ? 'purchase-uncertain' : 'inspection-uncertain';

      function currentCheck(receipt: string | undefined, saved: Evidence, observed: Evidence): Check {
        if (!receipt) return blocked;
        return action => {
          if (unavailableScopes.has(key)) return 'blocked';
          try {
            if (session().getItem(key) === receipt) return restriction(saved, observed, action);
          } catch {
            unavailableScopes.add(key);
          }
          return 'blocked';
        };
      }

      return {
        markUnresolved() { finish('reconciliation', known); },
        markUncertain() { finish(uncertainty, known); },
        markBindingRefused() {
          // Only previously observed open terms can establish what a later consumed receipt must match.
          finish(source === 'inspection' && known?.disposition === 'open' ? 'binding-refused' : 'reconciliation', known);
        },
        rejectOpenPurchase(): Check {
          if (source !== 'purchase' || known?.disposition !== 'open') {
            finish(uncertainty, known);
            return blocked;
          }
          return currentCheck(finish('ready', known), known, known);
        },
        observe(observed: Evidence | undefined, actionable: boolean, missingClaim = false): Check {
          // Invalid binding data cannot be reconciled with the pending record by ordinary retry.
          if (!observed) {
            finish(undefined, null);
            return blocked;
          }
          if (known && conflicts(known, observed)) {
            finish(observed.disposition === 'non-payable' ? 'reconciliation' : uncertainty, known);
            return blocked;
          }
          const saved: Evidence = {
            terms: observed.terms,
            order: known?.order ?? observed.order,
            transaction: known?.transaction ?? observed.transaction,
            disposition: known && dispositions.indexOf(known.disposition) > dispositions.indexOf(observed.disposition)
              ? known.disposition : observed.disposition,
          };
          const matches = (!saved.order || saved.order === observed.order)
            && (!saved.transaction || saved.transaction === observed.transaction);
          const resolvesPurchase = observed.disposition !== 'open' && observed.disposition !== 'closed'
            && !!observed.order && !!observed.transaction;
          const needsBoundReceipt = previous?.state === 'purchase-uncertain' || previous?.state === 'binding-refused';
          const usable = actionable && matches && (!needsBoundReceipt || resolvesPurchase)
            && (observed.disposition !== 'open' || saved.disposition === 'open')
            && (observed.disposition !== 'closed' || saved.disposition === 'closed');
          const needsReconciliation = missingClaim && !known;
          const receipt = finish(needsReconciliation ? 'reconciliation' : usable ? 'ready' : uncertainty, saved);
          return usable && !needsReconciliation ? currentCheck(receipt, saved, observed) : blocked;
        },
      };
    } catch {
      unavailableScopes.add(key);
    }
  }

  return {
    status(): 'new' | 'ready' | 'recheck' | 'purchase-recheck' | 'binding-recheck' | 'reconcile' {
      if (unavailableScopes.has(key)) return 'reconcile';
      try {
        const record = read(session());
        if (!record) return 'new';
        if (record.state === 'ready') return 'ready';
        if (record.state === 'pending' || record.state === 'reconciliation') return 'reconcile';
        if (record.state === 'binding-refused') return 'binding-recheck';
        return record.state === 'purchase-uncertain' ? 'purchase-recheck' : 'recheck';
      } catch {
        unavailableScopes.add(key);
        return 'reconcile';
      }
    },
    beginInspection() {
      const operation = begin('inspection');
      if (!operation) return;
      return {
        markUncertain: operation.markUncertain,
        markUnresolved: operation.markUnresolved,
        markBindingRefused: operation.markBindingRefused,
        observe(facts: CheckoutHandoff, missingClaim = false): Check {
          if (!facts) return operation.observe(undefined, false);
          const disposition = inspectionDisposition(facts);
          const observed = captureEvidence(captureTerms(facts), facts,
            disposition ?? (facts.status === 'consumed' ? 'consumed' : 'open'));
          return operation.observe(observed, disposition !== undefined, missingClaim);
        },
      };
    },
    beginPurchase(terms: Terms) {
      const capturedTerms = captureTerms(terms);
      if (!capturedTerms) return;
      const operation = begin('purchase', capturedTerms);
      if (!operation) return;
      return {
        markUncertain: operation.markUncertain,
        markUnresolved: operation.markUnresolved,
        rejectOpenPurchase: operation.rejectOpenPurchase,
        observe(receipt: Receipt): Check {
          if (!receipt) return operation.observe(undefined, false);
          const complete = validId(receipt.order_id) && validId(receipt.transaction_id);
          const disposition = receiptDisposition(receipt.checkout_url);
          const observed = captureEvidence(capturedTerms, receipt,
            disposition === 'non-payable' || complete ? disposition ?? 'consumed' : 'consumed');
          return operation.observe(observed, complete && disposition !== undefined);
        },
      };
    },
  };
}
