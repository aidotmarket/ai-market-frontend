import { useAuthStore, authSessionIdentity } from '@/store/auth';
import { getCapabilities } from '@/api/capabilities';
import { gatewayErrorCode } from '@/api/gatewayDelivery';
import { listSellerGateways } from '@/api/sellerGateways';
import { isGatewayUuid, type SellerGateway } from '@/types/sellerGateway';

export type GatewayAccess =
  | { state: 'ready'; gateways: SellerGateway[] }
  | { state: 'setup'; missingSteps: string[] }
  | { state: 'unavailable' | 'error' };

export function sellerSetupSteps(error: unknown): string[] | null {
  const response = (error as { response?: { status?: number; data?: { detail?: Record<string, unknown> } } })?.response;
  const detail = response?.data?.detail;
  if (response?.status !== 403 || detail?.error !== 'capability_required' || detail.capability !== 'seller' ||
      detail.effective_status === 'active' || !Array.isArray(detail.missing_steps)) return null;
  return detail.missing_steps.filter((step): step is string => typeof step === 'string');
}

export async function loadGatewayAccess(): Promise<GatewayAccess> {
  try {
    const { seller } = await getCapabilities();
    try {
      // Probe even during setup so the platform switch takes precedence.
      const gateways = await listSellerGateways();
      return seller.effective_status === 'active'
        ? { state: 'ready', gateways }
        : { state: 'setup', missingSteps: seller.missing_steps ?? [] };
    } catch (error) {
      if (gatewayErrorCode(error) === 'gateway_disabled') return { state: 'unavailable' };
      const missingSteps = sellerSetupSteps(error);
      if (missingSteps !== null) return { state: 'setup', missingSteps };
      return { state: 'error' };
    }
  } catch (error) {
    const missingSteps = sellerSetupSteps(error);
    return missingSteps === null ? { state: 'error' } : { state: 'setup', missingSteps };
  }
}

export type PairingReceipt = { request_id: string; attempt_id?: string; pending_until?: number };

const receiptPrefix = 'aim-gateway-pairing:';

async function withReceiptLock<T>(owner: string, operation: (locked: boolean) => T): Promise<T> {
  let entered = false;
  try {
    const locks = globalThis.navigator?.locks;
    if (typeof locks?.request === 'function') {
      return await locks.request('aim-gateway-pairing-receipt:' + owner, () => {
        entered = true;
        return operation(true);
      });
    }
  } catch (error) {
    if (entered) throw error;
  }
  return operation(false);
}

function canonicalReceipt(value: unknown): PairingReceipt | null {
  if (!value || typeof value !== 'object') return null;
  const { request_id, attempt_id, pending_until } = value as Record<string, unknown>;
  if (!isGatewayUuid(request_id)) return null;
  const receipt: PairingReceipt = { request_id };
  if (attempt_id !== undefined) {
    if (!isGatewayUuid(attempt_id)) return null;
    receipt.attempt_id = attempt_id;
  }
  if (typeof pending_until === 'number' && Number.isSafeInteger(pending_until) && pending_until > 0) {
    receipt.pending_until = pending_until;
  }
  return receipt;
}

function savePairingReceipt(owner: string, receipt: PairingReceipt | null): boolean {
  if (authSessionIdentity(useAuthStore.getState()) !== owner) return false;
  const key = receiptPrefix + owner;
  const value = canonicalReceipt(receipt);
  if (receipt && !value) return false;
  const serialized = value ? JSON.stringify(value) : null;
  try {
    if (serialized !== null) localStorage.setItem(key, serialized);
    else localStorage.removeItem(key);
    if (localStorage.getItem(key) !== serialized) return false;
  } catch { return false; }
  try { sessionStorage.removeItem(key); } catch { /* An older receipt may be inaccessible. */ }
  return true;
}

// Keep storage reads and any dependent writes together. Network requests run outside the lock.
export function withPairingReceipt<T>(owner: string,
  operation: (current: PairingReceipt | null, save: (receipt: PairingReceipt | null) => boolean) => T,
): Promise<T> {
  return withReceiptLock(owner, locked => {
    let sharedReadable = false;
    const save = (receipt: PairingReceipt | null) => locked && sharedReadable && savePairingReceipt(owner, receipt);
    let current = null;
    if (authSessionIdentity(useAuthStore.getState()) === owner) {
      const key = receiptPrefix + owner;
      try {
        const saved = localStorage.getItem(key);
        sharedReadable = true;
        current = canonicalReceipt(JSON.parse(saved ?? sessionStorage.getItem(key) ?? 'null'));
        if (saved === null && current) save(current);
      } catch { /* Storage can be blocked or malformed. */ }
    }
    return operation(current, save);
  });
}

export function readPairingReceipt(owner: string): Promise<PairingReceipt | null> {
  return withPairingReceipt(owner, current => current);
}

export function writePairingReceipt(owner: string, receipt: PairingReceipt | null, expectedRequestId: string): Promise<boolean> {
  return withPairingReceipt(owner, (current, save) => current?.request_id === expectedRequestId && save(receipt));
}

function retainPairingReceipt(owner: string | null, prior?: string | null): void {
  const staleOwners = new Set<string>();
  if (prior) staleOwners.add(prior);
  for (const storageName of ['localStorage', 'sessionStorage'] as const) {
    try {
      for (const key of Object.keys(window[storageName])) {
        if (key.startsWith(receiptPrefix) && (owner === null || key !== receiptPrefix + owner)) {
          staleOwners.add(key.slice(receiptPrefix.length));
        }
      }
    } catch { /* Storage can be blocked. */ }
  }
  for (const staleOwner of staleOwners) {
    void withReceiptLock(staleOwner, () => {
      for (const storageName of ['localStorage', 'sessionStorage'] as const) {
        try { window[storageName].removeItem(receiptPrefix + staleOwner); } catch { /* Storage can be blocked. */ }
      }
    });
  }
}

let trackingReceiptOwner = false;

// Keep the subscription for this document, including after leaving Gateways.
export function trackPairingReceiptOwner(owner: string | null): void {
  retainPairingReceipt(owner);
  if (trackingReceiptOwner) return;
  trackingReceiptOwner = true;
  useAuthStore.subscribe((state, previous) => {
    const current = authSessionIdentity(state);
    const prior = authSessionIdentity(previous);
    if (current !== prior) retainPairingReceipt(prior ? null : current, prior);
  });
}
