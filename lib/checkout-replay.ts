import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { isDirectCheckoutRefusalCode, type DirectCheckoutRefusalCode } from '@/lib/checkout-domain';
import type { LicenseAcceptanceFields } from '@/types';

export interface CheckoutReplay {
  acceptance: LicenseAcceptanceFields;
  checkoutRequestId?: string;
}

export type DirectCheckoutGuidanceCode = DirectCheckoutRefusalCode | 'ACTIVE_ORDER';

interface DirectCheckoutClaim {
  listingKey: string;
  replayKey: string;
  requestId?: string;
  settled: boolean;
}

type DirectRefusalListener = (claim: DirectCheckoutClaim, guidance?: DirectCheckoutGuidanceCode) => void;
const directRefusalListeners = new Set<DirectRefusalListener>();
const latestDirectClaims = new Map<string, DirectCheckoutClaim>();
const directReplayClaims = new Map<string, DirectCheckoutClaim>();
const retiredDirectReplays = new Map<string, string>();
const memoryRefusals = new Map<string, DirectCheckoutGuidanceCode | null>();
const directRefusalKey = (key: string) => `${key}:refusal`;
const operatorHoldKey = (key: string, requestId: string) => `${key}:operator:${requestId}`;
const memoryOperatorHolds = new Set<string>();
const operatorHoldListeners = new Set<() => void>();

// Scope to this buyer and purchase. Only a one-way handoff fingerprint enters storage.
export function checkoutReplayKey(userId: string, listingId: string, versionId?: string, handoffToken?: string): string {
  const handoff = handoffToken ? bytesToHex(sha256(new TextEncoder().encode(handoffToken))) : 'direct';
  return `checkout_replay:${JSON.stringify([userId, listingId, versionId || '', handoff])}`;
}

export function saveCheckoutReplay(key: string, replay: CheckoutReplay): void {
  try {
    sessionStorage.setItem(key, JSON.stringify(replay));
    if (replay.checkoutRequestId) retiredDirectReplays.delete(key);
  } catch { /* In-memory replay remains usable. */ }
}

export function clearCheckoutReplay(key: string): void {
  try { sessionStorage.removeItem(key); } catch { /* Storage can be disabled. */ }
}

export function hasDirectCheckoutOperatorHold(key: string, requestId?: string): boolean {
  if (!requestId) return false;
  const hold = operatorHoldKey(key, requestId);
  if (memoryOperatorHolds.has(hold)) return true;
  try { return sessionStorage.getItem(hold) === '1'; } catch { return false; }
}

export function holdDirectCheckoutForOperator(key: string, requestId: string): void {
  const hold = operatorHoldKey(key, requestId);
  try { sessionStorage.setItem(hold, '1'); } catch { memoryOperatorHolds.add(hold); }
  for (const listener of operatorHoldListeners) listener();
}

export function subscribeToDirectCheckoutOperatorHolds(listener: () => void): () => void {
  operatorHoldListeners.add(listener);
  return () => { operatorHoldListeners.delete(listener); };
}

export function readDirectCheckoutRefusal(key: string): DirectCheckoutGuidanceCode | undefined {
  if (memoryRefusals.has(key)) return memoryRefusals.get(key) ?? undefined;
  try {
    const code = sessionStorage.getItem(directRefusalKey(key));
    if (code === 'ACTIVE_ORDER' || isDirectCheckoutRefusalCode(code)) return code;
  } catch { /* Storage can be disabled. */ }
}

function writeDirectCheckoutRefusal(key: string, code: DirectCheckoutGuidanceCode | null): void {
  try {
    if (code) sessionStorage.setItem(directRefusalKey(key), code);
    else sessionStorage.removeItem(directRefusalKey(key));
    memoryRefusals.delete(key);
  } catch {
    // Keep guidance and successful clears available to subsequent mounts in this tab.
    memoryRefusals.set(key, code);
  }
}

export function clearDirectCheckoutRefusal(key: string): void {
  writeDirectCheckoutRefusal(key, null);
}

export function beginDirectCheckoutClaim(
  listingKey: string, replayKey: string, requestId?: string,
): DirectCheckoutClaim {
  const previous = directReplayClaims.get(replayKey);
  // An explicit retry takes over responses for the same frozen request.
  if (previous && previous.requestId === requestId) previous.settled = true;

  const claim = { listingKey, replayKey, requestId, settled: false };
  latestDirectClaims.set(listingKey, claim);
  if (requestId) directReplayClaims.set(replayKey, claim);
  return claim;
}

function settleDirectCheckoutClaim(claim: DirectCheckoutClaim): boolean {
  if (claim.settled) return false;
  claim.settled = true;
  if (directReplayClaims.get(claim.replayKey) === claim) directReplayClaims.delete(claim.replayKey);
  return latestDirectClaims.get(claim.listingKey) === claim;
}

export function completeDirectCheckoutClaim(claim: DirectCheckoutClaim): void {
  if (settleDirectCheckoutClaim(claim)) clearDirectCheckoutRefusal(claim.listingKey);
}

export function retireDirectCheckoutReplay(
  claim: DirectCheckoutClaim, code: DirectCheckoutGuidanceCode, onPublish?: () => void,
): void {
  if (claim.settled) return;
  const { replayKey, listingKey, requestId } = claim;
  // Retire this acceptance independently of which version owns the listing guidance.
  if (requestId) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(replayKey) || 'null');
      if (saved?.checkoutRequestId === requestId) sessionStorage.removeItem(replayKey);
    } catch {
      retiredDirectReplays.set(replayKey, requestId);
    }
  }

  const guidance = settleDirectCheckoutClaim(claim) ? code : undefined;
  if (guidance) {
    writeDirectCheckoutRefusal(listingKey, guidance);
    onPublish?.();
  }
  for (const listener of directRefusalListeners) listener(claim, guidance);
}

export function subscribeToDirectCheckoutRefusals(listener: DirectRefusalListener): () => void {
  directRefusalListeners.add(listener);
  return () => { directRefusalListeners.delete(listener); };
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
      || (!handoff && (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(saved.checkoutRequestId)
        || retiredDirectReplays.get(key) === saved.checkoutRequestId))) return null;
    // Restore only known acceptance fields; never credentials or submitted CSRF.
    return { acceptance: {
      accept_license_sha256: a.accept_license_sha256, accept_covenant_sha256: a.accept_covenant_sha256,
      accept_rider_sha256: a.accept_rider_sha256, authority_confirmed: true, typed_name: a.typed_name,
      signer_title: a.signer_title, business_legal_name: a.business_legal_name, jurisdiction: a.jurisdiction,
    }, ...(!handoff ? { checkoutRequestId: saved.checkoutRequestId } : {}) };
  } catch { return null; }
}
