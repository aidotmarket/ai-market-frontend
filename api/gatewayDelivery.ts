import { api } from './client';
import type { GatewayDelivery, GatewayPermission, GatewayProblem } from '@/types/gatewayDelivery';

const path = (orderId: string) => `/orders/${encodeURIComponent(orderId)}/gateway-delivery`;

type Headers = { get?: (name: string) => unknown; [name: string]: unknown } | undefined;

function header(headers: Headers, name: string): unknown {
  return headers?.get?.(name) ?? headers?.[name];
}

/**
 * Buyer clock minus server clock in ms, or null when the answer carries no
 * server time. Backend #1511 sends server_time. Otherwise use the HTTP Date
 * header, which a cross-origin page can read only if CORS exposes it (today's
 * backend does not). Both are stamped before the answer arrives, so the server
 * clock estimate errs late, which keeps a link visible rather than hiding it.
 */
export function clockOffset(serverTime: unknown, headers?: Headers, receivedAt = Date.now()): number | null {
  for (const value of [serverTime, header(headers, 'date')]) {
    const parsed = typeof value === 'string' ? Date.parse(value) : NaN;
    if (Number.isFinite(parsed)) return receivedAt - parsed;
  }
  return null;
}

export async function getGatewayDelivery(orderId: string): Promise<{ delivery: GatewayDelivery; retryAfter: number | null; offset: number | null }> {
  const response = await api.get<GatewayDelivery>(path(orderId));
  const retry = response.headers['retry-after'];
  const seconds = Number(retry);
  return {
    delivery: response.data,
    retryAfter: retry != null && Number.isFinite(seconds) && seconds > 0 ? seconds : null,
    offset: clockOffset(response.data?.server_time, response.headers as Headers),
  };
}

export async function reissueGatewayPermission(orderId: string, fileId: string, mode: 'restart' | 'resume', replacesJti?: string | null): Promise<{ permission: GatewayPermission; offset: number | null }> {
  const url = `${path(orderId)}/files/${encodeURIComponent(fileId)}/permissions`;
  // No retry without replaces_jti: today's backend refuses the field with 422,
  // and asking again without it could revoke a newer link from another tab.
  // The page loads the state again and the buyer decides (refusedReplacesJti).
  const response = await api.post<GatewayPermission & { server_time?: string }>(url, replacesJti ? { mode, replaces_jti: replacesJti } : { mode });
  const { server_time: serverTime, ...permission } = response.data;
  return { permission, offset: clockOffset(serverTime, response.headers as Headers) };
}

export async function reportGatewayProblem(orderId: string, body: { category: 'missing_data' | 'corrupted'; file_ids: string[]; note?: string }): Promise<GatewayProblem> {
  const response = await api.post<GatewayProblem>(`${path(orderId)}/problems`, body);
  return response.data;
}

/** Today's backend refused replaces_jti (422 before it acts): nothing changed. */
export function refusedReplacesJti(error: unknown): boolean {
  return (error as { response?: { status?: number } })?.response?.status === 422 && gatewayErrorCode(error) === 'invalid_request';
}

export function gatewayErrorCode(error: unknown): string | null {
  const data = (error as { response?: { data?: { error?: { code?: unknown } } } })?.response?.data;
  return typeof data?.error?.code === 'string' ? data.error.code : null;
}

/** details of a 409 permission_superseded or permission_in_use (backend #1511). */
export function supersededDetails(error: unknown): { currentJti: string | null; permission: GatewayPermission | null; offset: number | null } {
  const details = (error as { response?: { data?: { error?: { details?: { current_jti?: unknown; permission?: unknown; server_time?: unknown } } } } })?.response?.data?.error?.details;
  const permission = details?.permission;
  return {
    currentJti: typeof details?.current_jti === 'string' ? details.current_jti : null,
    permission: permission && typeof permission === 'object' && typeof (permission as GatewayPermission).browser_url === 'string' ? permission as GatewayPermission : null,
    offset: clockOffset(details?.server_time),
  };
}
