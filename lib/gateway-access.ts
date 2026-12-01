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

export function readPairingReceipt(owner: string): PairingReceipt | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(receiptPrefix + owner) ?? 'null');
    if (isGatewayUuid(value?.request_id)) return {
      request_id: value.request_id,
      ...(isGatewayUuid(value.attempt_id) ? { attempt_id: value.attempt_id } : {}),
    };
  } catch { /* Storage can be blocked. */ }
  return null;
}

export function writePairingReceipt(owner: string, receipt: PairingReceipt | null): void {
  try {
    const key = receiptPrefix + owner;
    if (receipt && isGatewayUuid(receipt.request_id)) sessionStorage.setItem(key, JSON.stringify({
      request_id: receipt.request_id,
      ...(isGatewayUuid(receipt.attempt_id) ? { attempt_id: receipt.attempt_id } : {}),
    }));
    else sessionStorage.removeItem(key);
  } catch { /* Pairing can continue in this visit. */ }
}

function retainPairingReceipt(owner: string | null): void {
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(receiptPrefix) && key !== receiptPrefix + owner) sessionStorage.removeItem(key);
    }
  } catch { /* Storage can be blocked. */ }
}

let trackingReceiptOwner = false;

// Keep the subscription for this document, including after leaving Gateways.
export function trackPairingReceiptOwner(owner: string | null): void {
  retainPairingReceipt(owner);
  if (trackingReceiptOwner) return;
  trackingReceiptOwner = true;
  useAuthStore.subscribe((state, previous) => {
    const current = authSessionIdentity(state);
    if (current !== authSessionIdentity(previous)) retainPairingReceipt(current);
  });
}
