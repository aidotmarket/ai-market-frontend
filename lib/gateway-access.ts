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

export type PairingReceipt = { request_id: string; attempt_id?: string };

const receiptPrefix = 'aim-gateway-pairing:';

function canonicalReceipt(value: unknown): PairingReceipt | null {
  if (!value || typeof value !== 'object') return null;
  const { request_id, attempt_id } = value as Record<string, unknown>;
  if (!isGatewayUuid(request_id)) return null;
  if (attempt_id === undefined) return { request_id };
  if (!isGatewayUuid(attempt_id)) return null;
  return { request_id, attempt_id };
}

export function readPairingReceipt(owner: string): PairingReceipt | null {
  const key = receiptPrefix + owner;
  try {
    const saved = localStorage.getItem(key);
    if (saved !== null) return canonicalReceipt(JSON.parse(saved));
    const previous = canonicalReceipt(JSON.parse(sessionStorage.getItem(key) ?? 'null'));
    return previous ? writePairingReceipt(owner, previous) ?? previous : null;
  } catch { /* Storage can be blocked. */ }
  return null;
}

export function writePairingReceipt(owner: string, receipt: PairingReceipt | null, expectedRequestId: string | null = null): PairingReceipt | null {
  if (authSessionIdentity(useAuthStore.getState()) !== owner) return null;
  const key = receiptPrefix + owner;
  const value = canonicalReceipt(receipt);
  try { sessionStorage.removeItem(key); } catch { /* An older receipt may be inaccessible. */ }
  try {
    // Return a competing receipt so a tab can resume it instead of creating another attempt.
    const saved = localStorage.getItem(key);
    let current = null;
    try { current = canonicalReceipt(JSON.parse(saved ?? 'null')); } catch { /* An invalid receipt can be replaced. */ }
    if ((current?.request_id ?? null) !== expectedRequestId) return current;
    if (value) localStorage.setItem(key, JSON.stringify(value));
    else localStorage.removeItem(key);
  } catch { /* Pairing can continue in this visit. */ }
  return null;
}

function retainPairingReceipt(owner: string | null): void {
  for (const storageName of ['localStorage', 'sessionStorage'] as const) {
    try {
      const storage = window[storageName];
      for (const key of Object.keys(storage)) {
        if (key.startsWith(receiptPrefix) && (!owner || key !== receiptPrefix + owner)) storage.removeItem(key);
      }
    } catch { /* Storage can be blocked. */ }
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
    if (current !== prior) retainPairingReceipt(prior ? null : current);
  });
}
