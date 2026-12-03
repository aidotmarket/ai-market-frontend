export interface DoorCheck {
  state: 'never' | 'pending' | 'passed' | 'failed';
  checked_at: string | null;
  failure_code: string | null;
  certificate_flags: string[];
}

export interface GatewayBlocker { code: string; file_id?: string; since?: string }

export interface SellerGateway {
  gateway_id: string;
  name: string;
  status: string;
  status_reason: string | null;
  version: string | null;
  minimum_version: string;
  last_seen_at: string | null;
  egress_check: { state: string; checked_at: string | null };
  door_url: string | null;
  door_check: DoorCheck;
  identity_ack_at: string | null;
  listing_count: number;
  open_order_count: number;
  can_publish: boolean;
  blockers: GatewayBlocker[];
}

export interface PairingCode {
  code: string;
  expires_at: string;
  image: string;
  version: string;
  minimum_version: string;
  install_guide_url: string;
  compose_snippet: string;
}

export interface GatewayFile {
  file_id: string;
  display_name: string;
  size_bytes: number;
  media_type: string;
  content_commitment: string;
  first_seen_at: string;
  changed_at: string;
  present: boolean;
  description: {
    state: 'not_requested' | 'requested' | 'described' | 'failed' | 'stale';
    requested_at: string | null;
    described_at: string | null;
    sha256: string | null;
    row_count: number;
    columns: { name: string; type: string; null_rate_pct: number | null; distinct_bucket: string }[];
    failure_code: string | null;
  };
  offerable: boolean;
  listing_version_ids: string[];
}

export type GatewayMessageType = 'hello' | 'inventory' | 'description' | 'receipt' | 'canary_result' | 'offer_ack' | 'prepare_ack' | 'revocation_ack' | 'error';
export interface ReceivedMessage {
  seq: number;
  received_at: string;
  message_type: GatewayMessageType;
  body: Record<string, unknown>;
}

export interface GatewayPage<T> { next_cursor: string | null; }
export interface FilesPage extends GatewayPage<GatewayFile> { files: GatewayFile[] }
export interface ReceivedPage extends GatewayPage<ReceivedMessage> { messages: ReceivedMessage[] }
export interface WithRetry<T> { data: T; retryAfter: number | null }

export interface PairingCapabilities {
  schema_version: 1;
  pairing_mode: 'legacy' | 'new' | 'closed';
  onboarding_enabled: boolean;
}

export interface PairingAttempt {
  attempt_id: string;
  request_id: string;
  state: 'waiting' | 'paired' | 'expired' | 'replaced' | 'cancelled' | 'retry';
  created_at: string;
  expires_at: string;
  paired_at: string | null;
  gateway_id: string | null;
  server_time: string;
  remaining_creations: number;
  creation_reset_at: string | null;
  retry_after_seconds: number;
}

export interface PairingAttemptInput {
  request_id: string;
  code: string;
  replace_attempt_id: string | null;
}

export interface GatewayRelease {
  schema_version: 1;
  kit_version: string;
  gateway_version: string;
  minimum_version: string;
  image: string;
  manifest_url: string;
  signature_url: string;
  install_guide_url: string;
  onboarding_enabled: boolean;
  synthetic_protocol: 1;
}

const versionNumber = '(?:0|[1-9][0-9]*)';
const prereleaseIdentifier = '(?:' + versionNumber + '|[0-9]*[A-Za-z-][0-9A-Za-z-]*)';
const semver = new RegExp(
  '^' + [versionNumber, versionNumber, versionNumber].join('\\.') +
  '(?:-' + prereleaseIdentifier + '(?:\\.' + prereleaseIdentifier + ')*)?' +
  '(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$',
);

const releaseHttpsUrl = /^https:\/\/([A-Za-z0-9.-]{1,253})(?::([0-9]{1,5}))?(?:\/(?:[A-Za-z0-9._~!$&'()*+,;=:@/-]|%[0-9A-Fa-f]{2})*)?$/;
const dnsLabel = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

function isReleaseHttpsUrl(value: unknown): boolean {
  // Match the backend's release pin validation before any URL normalization.
  const match = typeof value === 'string' ? releaseHttpsUrl.exec(value) : null;
  if (!match) return false;
  const [, host, port] = match;
  const labels = host.split('.');
  const tld = labels[labels.length - 1];
  return (port === undefined || (Number(port) >= 1 && Number(port) <= 65535)) &&
    labels.length >= 2 && /^[A-Za-z]/.test(tld) && tld.toLowerCase() !== 'localhost' && labels.every(label => dnsLabel.test(label));
}

export function isGatewayRelease(value: unknown): value is GatewayRelease {
  if (!value || typeof value !== 'object') return false;
  const data = value as Record<string, unknown>;
  return data.schema_version === 1 &&
    [data.kit_version, data.gateway_version, data.minimum_version].every(
      version => typeof version === 'string' && semver.test(version) && version.trim() === version,
    ) &&
    typeof data.image === 'string' && /^ghcr\.io\/aidotmarket\/aim-gateway@sha256:[0-9a-f]{64}$/.test(data.image) &&
    data.image.trim() === data.image &&
    [data.manifest_url, data.signature_url, data.install_guide_url].every(isReleaseHttpsUrl) &&
    typeof data.onboarding_enabled === 'boolean' &&
    data.synthetic_protocol === 1;
}

export type GatewayPlatform = 'linux_server' | 'linux_cloud' | 'windows_wsl2';
export type GatewayConnection = 'own_https' | 'cloudflare_named';

export interface GatewayPreparation {
  kit_version: string;
  platform: GatewayPlatform;
  door_choice: GatewayConnection;
  provider_in_front: boolean;
  traffic_disclosure_ack: true;
  plan_terms_ack?: true;
  windows_availability_ack?: true;
  docker_licence_ack?: true;
}

export interface GatewayOnboarding {
  schema_version: 1;
  as_of: string;
  gateway_id: string | null;
  attempt: PairingAttempt | null;
  missing_steps: string[];
  gateway_blockers: GatewayBlocker[];
  file_blockers: GatewayBlocker[];
  usable: boolean;
  ready_to_list: boolean;
  journey_acknowledged: boolean;
  onboarding_started_at: string | null;
  first_ready_at: string | null;
  evidence: {
    /** C5 adds the worker mode to the C3 projection. */
    mode?: 'off' | 'observe' | 'enforce';
    protocol: 1 | null;
    door_epoch: number | null;
    last_full_pass_at: string | null;
    last_pass_at: string | null;
    expires_at: string | null;
    classification: 'pass' | 'door_failure' | 'gateway_no_answer' | 'aim_delay' | 'never';
    stage: string | null;
    checked_at: string | null;
    next_attempt_at: string | null;
  };
  items: {
    id: string;
    category: 'account' | 'local' | 'gateway' | 'file';
    state: 'needs_you' | 'checking' | 'ready' | 'failed' | 'unverified';
    owner: 'seller' | 'it' | 'aim';
    code: string | null;
    evidence_at: string | null;
    source: 'backend' | 'outside_worker' | 'seller_report' | 'acknowledgement' | 'none';
    next_action: string | null;
    next_check_at: string | null;
    file_id: string | null;
  }[];
  retry_after_seconds: number;
}

export type GatewayChecklistItem = GatewayOnboarding['items'][number];

export interface GatewayOnboardingSelectors {
  gateway_id?: string;
  attempt_id?: string;
  listing_id?: string;
}

export function isGatewayUuid(value: unknown): value is string {
  return typeof value === 'string' && value.length === 36 &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
}

const gatewayContextPage = '/dashboard/gateways';

export function isGatewayContextPage(page: string): boolean {
  return page === gatewayContextPage || page.startsWith(`${gatewayContextPage}/`);
}

export function gatewayChatContext(gatewayId?: string | null, attemptId?: string | null, listingId?: string | null) {
  return {
    page: gatewayContextPage,
    ...(isGatewayUuid(gatewayId) ? { gateway_id: gatewayId } : {}),
    ...(isGatewayUuid(attemptId) ? { attempt_id: attemptId } : {}),
    ...(isGatewayUuid(listingId) ? { listing_id: listingId } : {}),
  };
}
