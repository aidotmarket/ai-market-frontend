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
const directReplays = new Map<string, { replay: CheckoutReplay; stored: boolean }>();
const memoryRefusals = new Map<string, DirectCheckoutGuidanceCode | null>();
const directRefusalKey = (key: string) => `${key}:refusal`;
const operatorHoldKey = (key: string, requestId: string) => `${key}:operator:${requestId}`;
const memoryOperatorHolds = new Map<string, { requestIds: Set<string>; replay?: CheckoutReplay }>();
const operatorHoldListeners = new Set<() => void>();

// Scope to this buyer and purchase. Only a one-way handoff fingerprint enters storage.
export function checkoutReplayKey(userId: string, listingId: string, versionId?: string, handoffToken?: string): string {
  const handoff = handoffToken ? bytesToHex(sha256(new TextEncoder().encode(handoffToken))) : 'direct';
  return `checkout_replay:${JSON.stringify([userId, listingId, versionId || '', handoff])}`;
}

export function saveCheckoutReplay(key: string, replay: CheckoutReplay): void {
  const { checkoutRequestId } = replay;
  const previous = checkoutRequestId ? directReplays.get(key) : undefined;
  let stored = !!previous?.stored && previous.replay.checkoutRequestId === checkoutRequestId;
  try {
    sessionStorage.setItem(key, JSON.stringify(replay));
    stored = true;
    if (checkoutRequestId) retiredDirectReplays.delete(key);
  } catch { /* In-memory replay remains usable. */ }
  if (checkoutRequestId) directReplays.set(key, { replay, stored });
}

export function clearCheckoutReplay(key: string, requestId?: string): void {
  if (!requestId) {
    try { sessionStorage.removeItem(key); } catch { /* Storage can be disabled. */ }
    return;
  }

  const current = directReplays.get(key);
  const matches = current?.replay.checkoutRequestId === requestId;
  if (matches) directReplays.delete(key);
  let storedRequestId = matches && current.stored ? requestId : undefined;
  try {
    storedRequestId = JSON.parse(sessionStorage.getItem(key) || 'null')?.checkoutRequestId;
  } catch { /* Use the last successful write or read for this scope. */ }
  if (storedRequestId !== requestId) return;
  try { sessionStorage.removeItem(key); } catch { retiredDirectReplays.set(key, requestId); }
}

function rememberOperatorHold(key: string, requestId: string, replay?: CheckoutReplay): void {
  const known = memoryOperatorHolds.get(key) ?? { requestIds: new Set<string>(), replay: undefined };
  known.requestIds.add(requestId);
  if (replay) known.replay = replay;
  memoryOperatorHolds.set(key, known);
}

export function hasDirectCheckoutOperatorHold(
  key: string, requestId = directReplays.get(key)?.replay.checkoutRequestId ?? memoryOperatorHolds.get(key)?.replay?.checkoutRequestId,
): boolean {
  if (!requestId) return false;
  if (memoryOperatorHolds.get(key)?.requestIds.has(requestId)) return true;
  try {
    if (sessionStorage.getItem(operatorHoldKey(key, requestId)) === '1') {
      const current = directReplays.get(key)?.replay;
      rememberOperatorHold(key, requestId, current?.checkoutRequestId === requestId ? current : undefined);
      return true;
    }
  } catch { /* Previously observed holds remain in memory. */ }
  return false;
}

export function holdDirectCheckoutForOperator(key: string, replay: CheckoutReplay): void {
  const requestId = replay.checkoutRequestId;
  if (!requestId) return;
  rememberOperatorHold(key, requestId, replay);
  try { sessionStorage.setItem(operatorHoldKey(key, requestId), '1'); } catch { /* The hold is available in memory. */ }
  // A sibling may have cleared this replay before the operator response arrived.
  // Leave any newer, independent request for the same scope in place.
  const current = directReplays.get(key);
  if (!current || (current.replay.checkoutRequestId === requestId && !current.stored)) saveCheckoutReplay(key, replay);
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
  if (requestId) clearCheckoutReplay(replayKey, requestId);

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
  const current = handoff ? undefined : directReplays.get(key);
  const held = handoff ? undefined : memoryOperatorHolds.get(key)?.replay;
  if (current && (!current.stored || hasDirectCheckoutOperatorHold(key, current.replay.checkoutRequestId))) return current.replay;
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) || 'null');
    const a = saved?.acceptance;
    if (!a || a.authority_confirmed !== true
      || !['accept_license_sha256', 'accept_covenant_sha256'].every(field => /^[a-f0-9]{64}$/.test(a[field]))
      || (a.accept_rider_sha256 != null && !/^[a-f0-9]{64}$/.test(a.accept_rider_sha256))
      || !['typed_name', 'signer_title', 'business_legal_name'].every(field => typeof a[field] === 'string' && a[field].trim())
      || !/^[A-Z]{2}$/.test(a.jurisdiction)
      || (!handoff && (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(saved.checkoutRequestId)
        || retiredDirectReplays.get(key) === saved.checkoutRequestId))) return held ?? null;
    // Restore only known acceptance fields; never credentials or submitted CSRF.
    const replay: CheckoutReplay = { acceptance: {
      accept_license_sha256: a.accept_license_sha256, accept_covenant_sha256: a.accept_covenant_sha256,
      accept_rider_sha256: a.accept_rider_sha256, authority_confirmed: true, typed_name: a.typed_name,
      signer_title: a.signer_title, business_legal_name: a.business_legal_name, jurisdiction: a.jurisdiction,
    }, ...(!handoff ? { checkoutRequestId: saved.checkoutRequestId } : {}) };
    if (!handoff) directReplays.set(key, { replay, stored: true });
    return replay;
  } catch { return current?.replay ?? held ?? null; }
}
