import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { CheckoutHandoff } from '@/api/checkout';
import type { LicenseAcceptanceFields } from '@/types';

export interface CheckoutReplay {
  acceptance: LicenseAcceptanceFields;
  checkoutRequestId?: string;
}

const replayPrefix = 'checkout_replay:';
const handoffFingerprint = (token: string) => bytesToHex(sha256(new TextEncoder().encode(token)));
export interface HandoffCheckoutRefusal {
  kind: 'retry' | 'terminal' | 'inspect';
  message?: string;
  webPath?: string;
}

type HandoffPurchase = Pick<CheckoutHandoff, 'handoff_id' | 'listing_id' | 'version_id' | 'price_cents' | 'currency'
  | 'license_sha256' | 'covenant_sha256' | 'rider_sha256' | 'order_id' | 'transaction_id'>;

interface HandoffCheckoutScope {
  reviews: number;
  pending: number;
  refusal?: HandoffCheckoutRefusal;
  purchase?: HandoffPurchase;
}

const handoffCheckouts = new Map<string, HandoffCheckoutScope>();
const handoffCheckoutListeners = new Set<() => void>();

export function handoffCheckoutKey(userId: string, token: string): string {
  return JSON.stringify([userId, handoffFingerprint(token)]);
}

function getHandoffCheckout(key: string): HandoffCheckoutScope {
  let scope = handoffCheckouts.get(key);
  if (!scope) {
    scope = { reviews: 0, pending: 0 };
    handoffCheckouts.set(key, scope);
  }
  return scope;
}

function releaseHandoffCheckout(key: string, scope: HandoffCheckoutScope): void {
  // A request can still record a refusal after the review leaves.
  if (!scope.reviews && !scope.pending && !scope.refusal) handoffCheckouts.delete(key);
}

export function retainHandoffCheckout(key: string): () => void {
  const scope = getHandoffCheckout(key);
  scope.reviews++;
  return () => {
    scope.reviews--;
    releaseHandoffCheckout(key, scope);
  };
}

export function observeHandoffPurchase(key: string, handoff: CheckoutHandoff): boolean {
  const scope = getHandoffCheckout(key);
  const known = scope.purchase;
  const { handoff_id, listing_id, version_id, price_cents, currency, license_sha256, covenant_sha256, rider_sha256,
    order_id, transaction_id } = handoff;
  if (known && (known.handoff_id !== handoff_id || known.listing_id !== listing_id || known.version_id !== version_id
    || known.price_cents !== price_cents || known.currency !== currency || known.license_sha256 !== license_sha256
    || known.covenant_sha256 !== covenant_sha256 || known.rider_sha256 !== rider_sha256
    || (known.order_id && known.order_id !== order_id) || (known.transaction_id && known.transaction_id !== transaction_id))) {
    return false;
  }
  scope.purchase = { handoff_id, listing_id, version_id, price_cents, currency, license_sha256, covenant_sha256,
    rider_sha256, order_id, transaction_id };
  return true;
}

export function getHandoffCheckoutRefusal(key: string | null): HandoffCheckoutRefusal | null {
  return key ? handoffCheckouts.get(key)?.refusal ?? null : null;
}

// Scope to this buyer and purchase. Only a one-way handoff fingerprint enters storage.
export function checkoutReplayKey(userId: string, listingId: string, versionId?: string, handoffToken?: string): string {
  const handoff = handoffToken ? handoffFingerprint(handoffToken) : 'direct';
  return replayPrefix + JSON.stringify([userId, listingId, versionId || '', handoff]);
}

export function saveCheckoutReplay(key: string, replay: CheckoutReplay): void {
  try { sessionStorage.setItem(key, JSON.stringify(replay)); } catch { /* In-memory replay remains usable. */ }
}

export function clearCheckoutReplay(key: string): void {
  try { sessionStorage.removeItem(key); } catch { /* Storage can be disabled. */ }
}

export function subscribeToHandoffCheckout(listener: () => void): () => void {
  handoffCheckoutListeners.add(listener);
  return () => { handoffCheckoutListeners.delete(listener); };
}

export function recordHandoffCheckoutRefusal(userId: string, token: string, refusal: HandoffCheckoutRefusal): void {
  const scope = getHandoffCheckout(handoffCheckoutKey(userId, token));
  if (refusal.kind === 'terminal') discardHandoffCheckoutReplay(userId, token);
  if (scope.refusal?.kind === 'terminal') return;
  scope.refusal = refusal;
  for (const listener of handoffCheckoutListeners) listener();
}

export function trackHandoffRequest(key: string): () => void {
  const scope = getHandoffCheckout(key);
  scope.pending++;
  if (scope.pending === 1) for (const listener of handoffCheckoutListeners) listener();
  return () => {
    scope.pending--;
    if (!scope.pending) {
      releaseHandoffCheckout(key, scope);
      for (const listener of handoffCheckoutListeners) listener();
    }
  };
}

export function hasPendingHandoffRequest(key: string | null): boolean {
  return !!key && !!handoffCheckouts.get(key)?.pending;
}

function discardHandoffCheckoutReplay(userId: string, token: string): void {
  // A refused first inspection supplies neither the listing nor the version.
  const prefix = replayPrefix + '[' + JSON.stringify(userId) + ',';
  const suffix = ',' + JSON.stringify(handoffFingerprint(token)) + ']';
  try {
    for (let index = sessionStorage.length - 1; index >= 0; index--) {
      const key = sessionStorage.key(index);
      if (key?.startsWith(prefix) && key.endsWith(suffix)) clearCheckoutReplay(key);
    }
  } catch { /* Storage can be disabled. */ }
}

export function readCheckoutReplay(key: string, handoff: boolean): CheckoutReplay | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) || 'null');
    const a = saved?.acceptance;
    if (!a || a.authority_confirmed !== true
      || !['accept_license_sha256', 'accept_covenant_sha256'].every(field => /^[a-f0-9]{64}$/.test(a[field]))
      || (a.accept_rider_sha256 != null && !/^[a-f0-9]{64}$/.test(a.accept_rider_sha256))
      || !['typed_name', 'signer_title', 'business_legal_name'].every(field => typeof a[field] === 'string' && a[field].trim())
      || !/^[A-Z]{2}$/.test(a.jurisdiction)
      || (!handoff && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(saved.checkoutRequestId))) return null;
    // Restore only known acceptance fields; never credentials or submitted CSRF.
    return { acceptance: {
      accept_license_sha256: a.accept_license_sha256, accept_covenant_sha256: a.accept_covenant_sha256,
      accept_rider_sha256: a.accept_rider_sha256, authority_confirmed: true, typed_name: a.typed_name,
      signer_title: a.signer_title, business_legal_name: a.business_legal_name, jurisdiction: a.jurisdiction,
    }, ...(!handoff ? { checkoutRequestId: saved.checkoutRequestId } : {}) };
  } catch { return null; }
}
