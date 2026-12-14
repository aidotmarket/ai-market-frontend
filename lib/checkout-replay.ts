import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { LicenseAcceptanceFields } from '@/types';
import { isDirectCheckoutRefusalCode, type DirectCheckoutRefusalCode } from '@/lib/checkout-domain';

export interface CheckoutReplay {
  acceptance: LicenseAcceptanceFields;
  checkoutRequestId?: string;
}

const replayPrefix = 'checkout_replay:';
const handoffFingerprint = (token: string) => bytesToHex(sha256(new TextEncoder().encode(token)));
type DirectRefusalListener = (key: string, requestId: string, code: DirectCheckoutRefusalCode) => void;
const directRefusalListeners = new Set<DirectRefusalListener>();
const directRefusalKey = (key: string) => `${key}:refusal`;

export interface HandoffCheckoutRefusal {
  kind: 'retry' | 'terminal' | 'inspect';
  message?: string;
  webPath?: string;
}

// Retain payment suppression across review remounts and same-buyer session changes.
const handoffRefusals = new Map<string, HandoffCheckoutRefusal>();
const handoffCheckoutListeners = new Set<() => void>();
const pendingHandoffRequests = new Map<string, number>();

export function handoffCheckoutKey(userId: string, token: string): string {
  return JSON.stringify([userId, handoffFingerprint(token)]);
}

export function getHandoffCheckoutRefusal(key: string | null): HandoffCheckoutRefusal | null {
  return key ? handoffRefusals.get(key) ?? null : null;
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

export function readDirectCheckoutRefusal(key: string): DirectCheckoutRefusalCode | undefined {
  try {
    const code = sessionStorage.getItem(directRefusalKey(key));
    if (isDirectCheckoutRefusalCode(code)) return code;
  } catch { /* Storage can be disabled. */ }
}

export function saveDirectCheckoutRefusal(key: string, code: DirectCheckoutRefusalCode): void {
  try { sessionStorage.setItem(directRefusalKey(key), code); } catch { /* Storage can be disabled. */ }
}

export function clearDirectCheckoutRefusal(key: string): void {
  clearCheckoutReplay(directRefusalKey(key));
}

export function retireDirectCheckoutReplay(
  key: string, listingKey: string, requestId: string, code: DirectCheckoutRefusalCode,
): void {
  // A response can arrive after this component has left or a fresh claim has been saved.
  if (readCheckoutReplay(key, false)?.checkoutRequestId === requestId) {
    clearCheckoutReplay(key);
    saveDirectCheckoutRefusal(listingKey, code);
  }
  for (const listener of directRefusalListeners) listener(key, requestId, code);
}

export function subscribeToDirectCheckoutRefusals(listener: DirectRefusalListener): () => void {
  directRefusalListeners.add(listener);
  return () => { directRefusalListeners.delete(listener); };
}

export function subscribeToHandoffCheckout(listener: () => void): () => void {
  handoffCheckoutListeners.add(listener);
  return () => { handoffCheckoutListeners.delete(listener); };
}

export function recordHandoffCheckoutRefusal(userId: string, token: string, refusal: HandoffCheckoutRefusal): void {
  const key = handoffCheckoutKey(userId, token);
  if (refusal.kind === 'terminal') discardHandoffCheckoutReplay(userId, token);
  if (handoffRefusals.get(key)?.kind === 'terminal') return;
  handoffRefusals.set(key, refusal);
  for (const listener of handoffCheckoutListeners) listener();
}

export function trackHandoffRequest(key: string): () => void {
  const pending = pendingHandoffRequests.get(key) ?? 0;
  pendingHandoffRequests.set(key, pending + 1);
  if (!pending) for (const listener of handoffCheckoutListeners) listener();
  return () => {
    const remaining = pendingHandoffRequests.get(key)! - 1;
    if (remaining) pendingHandoffRequests.set(key, remaining);
    else {
      pendingHandoffRequests.delete(key);
      for (const listener of handoffCheckoutListeners) listener();
    }
  };
}

export function hasPendingHandoffRequest(key: string | null): boolean {
  return !!key && pendingHandoffRequests.has(key);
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
