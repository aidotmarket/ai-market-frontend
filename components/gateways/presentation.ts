import type { GatewayBlocker, GatewayChecklistItem, GatewayFile, SellerGateway } from '@/types/sellerGateway';

export const DESCRIPTION_CONFIRMATION = "For tables, ai.market receives column names (after your gateway's rename and drop settings), their types and counts: the row count, null rates rounded to 5%, and bucketed distinct counts. For other files, ai.market receives only a SHA-256 fingerprint and the size. A fingerprint lets someone who already holds the same public file recognise it. A text file whose first line looks like a table row may be read as a table, and its first-line values would be sent as column names. Leave such files out before describing.";
export const GATEWAY_REMOVAL_EFFECT = 'Removing this connection takes its listings offline and stops new download permissions. Orders with undelivered files become blocked and a delivery problem freezes payout until support resolves or refunds them. Downloads already authorized for an order may finish before their deadline.';

export function dateLabel(value: string | null): string {
  if (!value) return 'Never';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Unknown' : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function doorCheckWaitMessage(resetAt: string | null): string {
  return resetAt ? `Please wait until ${dateLabel(resetAt)} before requesting another check.`
    : 'Another check is running or the retry limit was reached. Wait before requesting another check.';
}

export function statusReason(reason: string | null): string | null {
  if (!reason) return null;
  return ({
    egress_open: 'The network can reach more than the allowed ai.market host.',
    egress_unknown: 'ai.market has not yet verified the network restriction.',
    version_below_minimum: 'Ask your IT team to update the gateway.',
    never_connected: 'This gateway has not connected yet.',
  } as Record<string, string>)[reason] ?? 'This gateway needs attention. Check its status and try again.';
}

export function blockerMessage(blocker: GatewayBlocker, files: GatewayFile[]): string {
  const name = files.find(file => file.file_id === blocker.file_id)?.display_name ?? 'This file';
  return ({
    gateway_offline: 'The gateway is offline. Check its connection.',
    gateway_revoked: 'This connection was removed. Connect a new gateway to deliver future purchases.',
    version_below_minimum: 'Ask your IT team to update the gateway.',
    egress_open: 'Restrict outbound network access to api.ai.market, then rerun the check.',
    egress_unknown: "We are still checking that this gateway's outbound connection is locked down. If this stays unverified for more than 15 minutes, ask your IT team to run the preflight check or contact ai.market support.",
    door_url_missing: 'Add a public download address.',
    door_check_not_passed: 'Check the public download address and fix any issues shown.',
    door_check_stale: 'Check the public download address again. The last successful check was over 10 minutes ago.',
    identity_ack_missing: 'Read and acknowledge the identity notice.',
    data_format_mismatch: "This listing's format doesn't match all of its table files. Create a new listing from this gateway and leave the format empty.",
    file_not_described: `${name} needs a current description.`,
    file_stale: `${name} changed. Describe it again.`,
    file_missing: `${name} is missing. Restore the file or remove it from the listing.`,
    too_many_selected_files: 'Select up to 200 files in the listing editor.',
  } as Record<string, string>)[blocker.code] ?? 'This gateway needs attention. Check its setup and try again.';
}

export function doorFailure(code: string | null): string | null {
  if (!code) return null;
  return ({
    dns_failed: 'We could not find the public download address. Check the address and its DNS settings.',
    address_not_public: 'The download address is not publicly reachable. Ask your IT team to check the connection.',
    tls_failed: 'We could not make a secure connection to the download address. Check its certificate.',
    redirect_refused: 'The download address redirected the check. Enter the final address directly.',
    timeout: 'The download address did not respond in time. Ask your IT team to check the connection.',
    bad_signature: 'We could not confirm the response came from your gateway. Ask your IT team to check the address.',
    gateway_mismatch: 'The download address answered for a different gateway. Check that you entered the right address.',
    response_too_large: 'The response from the download address was too large. Ask your IT team to check the address.',
  } as Record<string, string>)[code] ?? 'We could not verify the download address. Check the gateway and try again.';
}

export function descriptionFailure(code: string | null): string {
  return ({
    read_error: 'The gateway could not read this file. Check access to the file and try again.',
    gateway_timeout: 'The gateway did not finish describing this file in time. Check the connection and try again.',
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

export function fileSizeLabel(bytes: number): string {
  const power = bytes >= 1024 ** 3 ? 3 : bytes >= 1024 ** 2 ? 2 : 1;
  const size = bytes / 1024 ** power;
  return `${size > 0 && size < 0.1 ? '<0.1' : size.toLocaleString(undefined, { maximumFractionDigits: 1 })} ${['KB', 'MB', 'GB'][power - 1]}`;
}

export function fileTypeLabel(mediaType: string): string {
  return ({
    'text/csv': 'CSV table',
    'text/tab-separated-values': 'TSV table',
    'application/x-ndjson': 'JSON Lines',
    'application/vnd.apache.parquet': 'Parquet table',
    'application/pdf': 'PDF document',
    'application/zip': 'ZIP archive',
    'text/plain': 'Text file',
  } as Record<string, string>)[mediaType] ?? (mediaType.startsWith('image/') ? 'Image' : 'File');
}

export function fileStatusLabel(file: GatewayFile): string {
  if (!file.present) return 'File missing';
  return ({
    not_requested: 'Description needed',
    requested: 'Preparing description',
    described: file.offerable ? 'Ready to select' : 'Review file',
    failed: descriptionFailure(file.description.failure_code),
    stale: 'File changed. Describe it again.',
  })[file.description.state] ?? 'Review file';
}

const checklistTitles: Record<string, string> = {
  account: 'Seller account', install: 'Installation', corporate_network: 'Company network',
  pair: 'Pair the gateway', connection: 'Connection to ai.market', revocation: 'Connection access',
  version: 'Gateway software', isolation: 'Outbound network access', door: 'Public download address',
  download: 'Test download', identity: 'Identity notice', file_selection: 'Selected files',
};

export const checklistStatus = {
  needs_you: 'Action needed', checking: 'Checking', ready: 'Ready', failed: 'Needs repair', unverified: 'Unverified',
};
export const checklistOwner = { seller: 'You', it: 'Your IT team', aim: 'ai.market' };
export const checklistSource = {
  backend: 'ai.market records', outside_worker: 'External check', seller_report: 'Your local report',
  acknowledgement: 'Your confirmation', none: 'No evidence yet',
};

export function checklistTitle(item: GatewayChecklistItem, files: GatewayFile[]): string {
  const file = item.file_id && files.find(file => file.file_id === item.file_id);
  return file ? file.display_name : (Object.hasOwn(checklistTitles, item.id) ? checklistTitles[item.id] : 'Selected file');
}

export function checklistAdvice(item: GatewayChecklistItem, files: GatewayFile[]): string | null {
  if (item.code === 'gateway_revoked') return GATEWAY_REMOVAL_EFFECT;
  if (item.code === 'clock_skew') return 'Ask your IT team to check the gateway machine’s clock and run the setup checks.';
  if (item.code === 'gateway_offline') return 'The gateway is offline. Ask your IT team to check its network connection.';
  if (item.code === 'never_connected') return 'The gateway hasn’t connected yet. Ask your IT team to review the setup checks.';
  if (item.code === 'door_check_stale') return 'The last address check expired. Wait for a new check or review the download address.';
  if (item.id === 'identity' && item.state === 'ready' && item.code) {
    return 'Ask your IT team to review the certificate name and expiry. This warning allows publishing.';
  }
  if (item.code === 'gateway_onboarding_read_failed') return 'We could not verify this step. Refresh the checklist.';
  if (item.code === 'egress_unknown') return item.owner === 'aim'
    ? 'Verification is taking longer than 15 minutes. Ask ai.market support to check the delay.'
    : 'We’re checking the network restriction. If this takes more than 15 minutes, contact ai.market support.';
  if (item.code === 'aim_delay') return 'The ai.market check is delayed. Wait for the next check or refresh the checklist.';
  if (item.code === 'file_missing' || item.code === 'data_format_mismatch' || item.code === 'too_many_selected_files') {
    return blockerMessage({ code: item.code, file_id: item.file_id ?? undefined }, files);
  }
  if (item.id === 'file_selection' || item.file_id) {
    if (item.next_action === 'retry_description') return descriptionFailure(item.code);
    if (item.state === 'checking') return 'A description was requested. Wait for the gateway to finish.';
    if (item.code === 'file_stale') return 'The file changed. Review it and describe it again.';
  }
  const action = item.next_action;
  return action && Object.hasOwn(checklistActions, action) ? checklistActions[action] : null;
}

const checklistActions: Record<string, string> = {
  run_preflight: 'Ask your IT team to run the setup checks in the install guide.',
  create_code: 'Create a pairing code to connect a gateway.',
  replace_code: 'Create a replacement code and enter it where the gateway runs.',
  enter_code_locally: 'Enter the pairing code where the gateway runs.',
  upgrade_kit: 'Ask your IT team to install the current gateway release.',
  repair_egress: 'Ask your IT team to restrict outbound access to api.ai.market.',
  set_door: 'Add a permanent HTTPS download address.',
  repair_door: 'Ask your IT team to check the download address. Start a new check after the repair.',
  ack_identity: 'Read and acknowledge the identity notice.',
  describe_file: 'Review what will be shared before describing this file.',
  restore_or_remove_file: 'Restore the file or remove it in the listing editor.',
  open_editor: 'Review the selected files in the listing editor.',
  wait_for_aim: 'Wait for the next check.',
  restart_or_upgrade_kit: 'Ask your IT team to check the gateway connection and installed release before retrying.',
};
