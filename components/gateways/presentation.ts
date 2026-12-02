import type { GatewayBlocker, GatewayFile, SellerGateway } from '@/types/sellerGateway';

export const DESCRIPTION_CONFIRMATION = "For tables, ai.market receives column names (after your gateway's rename and drop settings), their types and counts: the row count, null rates rounded to 5%, and bucketed distinct counts. For other files, ai.market receives only a SHA-256 fingerprint and the size. A fingerprint lets someone who already holds the same public file recognise it. A text file whose first line looks like a table row may be read as a table, and its first-line values would be sent as column names. Leave such files out before describing.";

export function dateLabel(value: string | null): string {
  if (!value) return 'Never';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Unknown' : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function statusReason(reason: string | null): string | null {
  if (!reason) return null;
  return ({
    egress_open: 'The network can reach more than the allowed ai.market host.',
    egress_unknown: 'ai.market has not yet verified the network restriction.',
    version_below_minimum: 'Update the gateway to the minimum version.',
    never_connected: 'This gateway has not connected yet.',
  } as Record<string, string>)[reason] ?? 'This gateway needs attention. Check its status and try again.';
}

export function blockerMessage(blocker: GatewayBlocker, files: GatewayFile[]): string {
  const name = files.find(file => file.file_id === blocker.file_id)?.display_name ?? 'This file';
  return ({
    gateway_offline: 'The gateway is offline. Check its connection.',
    gateway_revoked: 'This gateway has been revoked.',
    version_below_minimum: 'Update the gateway to the minimum version.',
    egress_open: 'Restrict outbound network access to api.ai.market, then rerun the check.',
    egress_unknown: "We are still checking that this gateway's outbound connection is locked down. If this stays unverified for more than 15 minutes, ask your IT team to run the preflight check or contact ai.market support.",
    door_url_missing: 'Add a public download address.',
    door_check_not_passed: 'Check the public download address and fix any issues shown.',
    door_check_stale: 'Check the public download address again. The last successful check was over 10 minutes ago.',
    identity_ack_missing: 'Read and acknowledge the identity notice.',
    data_format_mismatch: "This listing's format doesn't match all of its table files. Create a new listing from this gateway and leave the format empty.",
    file_not_described: `${name} needs a current description.`,
    file_stale: `${name} changed. Describe it again.`,
    file_missing: `${name} is missing from the latest inventory.`,
  } as Record<string, string>)[blocker.code] ?? 'This gateway needs attention. Check its setup and try again.';
}

export function doorFailure(code: string | null): string | null {
  if (!code) return null;
  return ({
    dns_failed: 'We could not find the public download address. Check the address and its DNS settings.',
    address_not_public: 'The download address is not publicly reachable.',
    tls_failed: 'We could not make a secure connection to the download address. Check its certificate.',
    redirect_refused: 'The download address redirected the check. Enter the final address directly.',
    timeout: 'The download address did not respond in time.',
    bad_signature: 'The gateway response signature did not verify.',
    gateway_mismatch: 'The download address answered for a different gateway.',
    response_too_large: 'The response from the download address was too large.',
  } as Record<string, string>)[code] ?? 'We could not verify the download address. Check the gateway and try again.';
}

export function descriptionFailure(code: string | null): string {
  return ({
    read_error: 'The gateway could not read this file.',
    gateway_timeout: 'The gateway did not finish describing this file in time.',
  } as Record<string, string>)[code ?? ''] ?? 'The file could not be described. Check the gateway and try again.';
}

export function gatewaySummary(gateway: SellerGateway): string {
  const label = gateway.status === 'online' ? 'Connected' :
    gateway.status === 'revoked' ? 'Connection removed' :
    gateway.status === 'offline' ? 'Offline' : 'Needs attention';
  const reason = statusReason(gateway.status_reason);
  return reason ? `${label}. ${reason}` : label;
}

export function gatewayListSummary(gateway: SellerGateway): string {
  if (gateway.status === 'revoked') return 'Connection removed';
  if (gateway.status === 'online') return 'Connected';
  if (gateway.status === 'offline') return gateway.status_reason === 'never_connected'
    ? 'Waiting for first connection' : 'Offline. Open the gateway to check its connection.';
  if (gateway.status_reason === 'version_below_minimum') return 'Update required. Open the gateway for details.';
  return 'Needs attention. Open the gateway to check its setup.';
}
