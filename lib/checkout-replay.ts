import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { LicenseAcceptanceFields } from '@/types';
import { checkoutOrderRefusalCode, isCheckoutOrderBlock, type CheckoutOrderBlockCode } from './checkout-domain';

export type CheckoutReplayBlock = {
  blockedCode: CheckoutOrderBlockCode;
  checkoutRequestId?: string;
};

type CheckoutReplay = {
  acceptance: LicenseAcceptanceFields;
  checkoutRequestId?: string;
  priorBlock?: CheckoutReplayBlock;
} | CheckoutReplayBlock;

type OrderRefusalCode = NonNullable<ReturnType<typeof checkoutOrderRefusalCode>>;
type ReplayRefusalListener = (key: string, checkoutRequestId: string | undefined, code?: OrderRefusalCode) => void;
const refusalListeners = new Set<ReplayRefusalListener>();

const replayPrefix = 'checkout_replay:';
const handoffFingerprint = (token: string) => bytesToHex(sha256(new TextEncoder().encode(token)));
const requestIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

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

export function subscribeToCheckoutRefusals(listener: ReplayRefusalListener): () => void {
  refusalListeners.add(listener);
  return () => { refusalListeners.delete(listener); };
}

export function retireCheckoutAcceptance(key: string, checkoutRequestId: string | undefined, code?: OrderRefusalCode): void {
  const replay = readCheckoutReplay(key, checkoutRequestId === undefined);
  if (replay && 'acceptance' in replay && replay.checkoutRequestId === checkoutRequestId) {
    const block = isCheckoutOrderBlock(code) ? { blockedCode: code, checkoutRequestId } : replay.priorBlock;
    if (block) saveCheckoutReplay(key, block);
    else clearCheckoutReplay(key);
  }
  // Storage writes in this document do not emit a storage event. A remounted
  // visit may already have restored this claim, including into memory only.
  for (const listener of refusalListeners) listener(key, checkoutRequestId, code);
}

// A refused first inspection can identify the buyer and handoff, but supplies no listing or version.
export function discardHandoffCheckoutAcceptance(userId: string, token: string): void {
  const prefix = replayPrefix + '[' + JSON.stringify(userId) + ',';
  const suffix = ',' + JSON.stringify(handoffFingerprint(token)) + ']';
  try {
    for (let index = sessionStorage.length - 1; index >= 0; index--) {
      const key = sessionStorage.key(index);
      if (!key?.startsWith(prefix) || !key.endsWith(suffix)) continue;
      const replay = readCheckoutReplay(key, true);
      if (replay && 'acceptance' in replay) clearCheckoutReplay(key);
    }
  } catch { /* Storage can be disabled. */ }
}

export function readCheckoutReplay(key: string, handoff: boolean): CheckoutReplay | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (!saved || (!handoff && (typeof saved.checkoutRequestId !== 'string' || !requestIdPattern.test(saved.checkoutRequestId)))) return null;
    const identity = handoff ? {} : { checkoutRequestId: saved.checkoutRequestId };
    if (Object.hasOwn(saved, 'blockedCode')) {
      return isCheckoutOrderBlock(saved.blockedCode) ? { ...identity, blockedCode: saved.blockedCode } : null;
    }
    const a = saved.acceptance;
    if (!a || a.authority_confirmed !== true
      || !['accept_license_sha256', 'accept_covenant_sha256'].every(field => /^[a-f0-9]{64}$/.test(a[field]))
      || (a.accept_rider_sha256 != null && !/^[a-f0-9]{64}$/.test(a.accept_rider_sha256))
      || !['typed_name', 'signer_title', 'business_legal_name'].every(field => typeof a[field] === 'string' && a[field].trim())
      || !/^[A-Z]{2}$/.test(a.jurisdiction)) return null;
    // Restore only known acceptance fields; never credentials or submitted CSRF.
    const prior = saved.priorBlock;
    const priorBlock = !handoff && prior && isCheckoutOrderBlock(prior.blockedCode)
      && typeof prior.checkoutRequestId === 'string' && requestIdPattern.test(prior.checkoutRequestId)
      ? { blockedCode: prior.blockedCode, checkoutRequestId: prior.checkoutRequestId } : undefined;
    return { acceptance: {
      accept_license_sha256: a.accept_license_sha256, accept_covenant_sha256: a.accept_covenant_sha256,
      accept_rider_sha256: a.accept_rider_sha256, authority_confirmed: true, typed_name: a.typed_name,
      signer_title: a.signer_title, business_legal_name: a.business_legal_name, jurisdiction: a.jurisdiction,
    }, ...identity, ...(priorBlock ? { priorBlock } : {}) };
  } catch { return null; }
}
