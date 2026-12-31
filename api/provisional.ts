import { agentPagesEnabled } from '@/lib/agent-pages';
import { isLegacyActionAuthError } from '@/lib/action-auth-error';
import { LISTING_UUID } from '@/lib/listing-http-status';
import { sessionCsrf } from '@/lib/session-csrf';
import { useAuthStore } from '@/store/auth';

const base = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000') + '/api/v1/provisional';
const scope = 'workspace.read';
const invalid = () => { throw new Error('Invalid response'); };

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
}

function text(value: unknown) {
  if (typeof value !== 'string') return invalid();
  return value;
}

function id(value: unknown) {
  const result = text(value);
  if (!LISTING_UUID.test(result)) return invalid();
  return result;
}

function revision(value: unknown) {
  const result = text(value);
  if (!result || [...result].length > 128 || /[\p{White_Space}\p{Cc}]/u.test(result)) invalid();
}

function count(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return invalid();
  return value;
}

function date(value: unknown) {
  const result = text(value);
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(result) ||
      !Number.isFinite(Date.parse(result)) || new Date(result.slice(0, 10)).toISOString().slice(0, 10) !== result.slice(0, 10)) {
    return invalid();
  }
  return result;
}

function nullable<T>(value: unknown, parse: (value: unknown) => T) {
  return value === null ? null : parse(value);
}

function list<T>(value: unknown, parse: (value: unknown) => T) {
  if (!Array.isArray(value)) return invalid();
  return value.map(parse);
}

function only(value: unknown, expected: string) {
  if (!Array.isArray(value) || value.length !== 1 || value[0] !== expected) invalid();
}

function review(value: unknown, claimId: string, buyerId: string) {
  const data = record(value);
  if (data.claim_id !== claimId.toLowerCase() || data.state !== 'pending' || data.thread_count !== 0 ||
      data.requested_import_scope !== 'unpaid_history_only' || data.financial_details_omitted !== true) invalid();
  only(data.warnings, 'untrusted_agent_origin');
  if (!/^[0-9a-f]{64}$/.test(text(data.review_digest))) invalid();
  const options = record(data.destination_options);
  if (options.buyer_id !== buyerId) invalid();
  const organizations = list(options.organizations, entry => {
    const org = record(entry);
    return { id: id(org.id), name: text(org.name) };
  });
  if (organizations.length > 1) invalid();
  const listings = list(data.listings, entry => {
    const listing = record(entry);
    revision(listing.listing_revision);
    return {
      id: id(listing.listing_id),
      title: nullable(listing.title, text),
      slug: nullable(listing.slug, text),
    };
  });
  if (count(data.saved_listing_count) !== listings.length) invalid();
  // Project only the review fields. Extra server data never enters the view.
  return {
    label: nullable(data.label, text),
    created: date(data.created_at),
    expires: date(data.expires_at),
    saved: count(data.saved_listing_count),
    threads: count(data.thread_count),
    listings,
    sellers: list(data.sellers, entry => {
      const seller = record(entry);
      id(seller.seller_id);
      return nullable(seller.display_name, text);
    }),
    digest: text(data.review_digest),
    buyer: id(options.buyer_id),
    organization: organizations[0] ?? null,
  };
}

function attachment(value: unknown) {
  const data = record(value);
  if (data.provenance_class !== 'untrusted_agent_origin') invalid();
  only(data.warnings, 'untrusted_agent_origin');
  text(data.public_handle);
  const status = text(data.status);
  if (!['active', 'reversed', 'expired', 'revoked', 'purged'].includes(status)) invalid();
  return {
    id: id(data.attachment_id),
    label: nullable(data.label, text),
    attached: date(data.attached_at),
    until: date(data.reversible_until),
    organization: nullable(data.destination_organization_id, id),
    status,
  };
}

function invite(value: unknown, buyerId: string) {
  const data = record(value);
  if ('invite_token' in data || data.destination_buyer_id !== buyerId) invalid();
  only(data.scopes, scope);
  return {
    id: id(data.invite_id),
    label: nullable(data.label, text),
    organization: nullable(data.destination_organization_id, id),
    created: date(data.created_at),
    expires: date(data.expires_at),
    used: nullable(data.used_at, date),
    revoked: nullable(data.revoked_at, date),
  };
}

export type Attachment = ReturnType<typeof attachment>;
export type Failure = 'unavailable' | 'sign-in' | 'rate-limited' | 'offline' | 'unknown' | 'error';
export type Review = ReturnType<typeof review>;
export type Invite = ReturnType<typeof invite>;

async function request<T>(
  path: string, signal: AbortSignal, parse: (value: unknown, buyerId: string) => T,
  body?: object, ticket?: string,
): Promise<T> {
  const { token, user, hydrated, isLoading, isAuthenticated } = useAuthStore.getState();
  if (!agentPagesEnabled() || !token || !user?.email_verified_at || !hydrated ||
      isLoading || !isAuthenticated || signal.aborted) throw 'error';
  const headers: Record<string, string> = { Authorization: 'Bearer ' + token };
  if (ticket) headers['X-Claim-Ticket'] = ticket;
  if (body) {
    headers['Content-Type'] = 'application/json';
    headers['X-CSRF-Token'] = sessionCsrf(token);
  }
  let response: Response;

  try {
    response = await fetch(base + path, {
      method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body),
      credentials: 'include', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    });
  } catch {
    // Never propagate transport errors, headers or response content to the UI.
    throw body ? 'unknown' : 'error';
  }
  const data = await response.json().catch(() => undefined);
  if (signal.aborted || useAuthStore.getState().token !== token) throw 'error';
  if (!response.ok) {
    if (response.status === 404) throw 'unavailable';
    if (response.status === 401) throw 'sign-in';
    if (response.status === 429) throw 'rate-limited';
    if (response.status === 503 && data?.detail?.code === 'provisional_unavailable') throw 'offline';
    if (response.status === 403 && isLegacyActionAuthError({ response: { data } })) throw 'sign-in';
    throw body ? 'unknown' : 'error';
  }
  try {
    return parse(data, user.id);
  } catch {
    throw body ? 'unknown' : 'error';
  }
}

const claimCode = /^[A-Za-z0-9_-]{43}$/;
// The backend decodes and re-encodes the 64-byte signature. Only two bits
// of the final base64url character carry data.
export const approvalCode = /^[A-Za-z0-9_-]{85}[AQgw]$/;

export function getReview(claimId: string, ticket: string, signal: AbortSignal) {
  if (!LISTING_UUID.test(claimId) || (ticket && !claimCode.test(ticket))) throw 'unavailable';
  return request('/claims/' + claimId, signal, (value, buyerId) => review(value, claimId, buyerId), undefined, ticket);
}

export function confirmReview(claimId: string, summary: Review, ticket: string, assertion: string, signal: AbortSignal) {
  if (!LISTING_UUID.test(claimId) || (ticket ? !claimCode.test(ticket) || assertion : !approvalCode.test(assertion))) {
    throw 'error';
  }
  const organization = summary.organization?.id ?? null;
  return request('/claims/' + claimId + '/confirm', signal, value => {
    const data = record(value);
    if (data.destination_buyer_id !== summary.buyer || data.destination_organization_id !== organization) invalid();
    id(data.principal_id);
    id(data.receipt_id);
    text(data.public_handle);
    count(data.control_generation);
    date(data.attached_at);
    return { id: id(data.attachment_id), until: date(data.reversible_until) };
  }, {
    review_digest: summary.digest,
    destination_buyer_id: summary.buyer,
    destination_organization_id: organization,
    confirm_untrusted_content: true,
    ticket: ticket || null,
    ...(ticket ? {} : { assertion }),
  });
}

export function reverseAttachment(attachmentId: string, signal: AbortSignal) {
  return request('/attachments/' + id(attachmentId) + '/reverse', signal, value => {
    const data = record(value);
    if (data.attachment_id !== attachmentId) invalid();
    id(data.principal_id);
    if (!['active', 'expired', 'revoked', 'purged'].includes(text(data.status))) invalid();
    count(data.control_generation);
    date(data.restored_expires_at);
  }, {});
}

function uniqueRows<T extends { id: string }>(items: T[]) {
  if (new Set(items.map(item => item.id)).size !== items.length) invalid();
  return items;
}

export function getAttachments(signal: AbortSignal) {
  return request('/attachments', signal, value => uniqueRows(list(value, attachment)));
}

export function getInvites(signal: AbortSignal) {
  return request('/invites', signal, (value, buyerId) => uniqueRows(list(value, row => invite(row, buyerId))));
}

export function createInvite(label: string | null, signal: AbortSignal) {
  return request('/invites', signal, (value, buyerId) => {
    const data = record(value);
    if (data.destination_buyer_id !== buyerId || data.destination_organization_id !== null) invalid();
    only(data.scopes, scope);
    const token = text(data.invite_token);
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) invalid();
    return { id: id(data.invite_id), token, expires: date(data.expires_at) };
  }, { scopes: [scope], organization_id: null, label, ttl_seconds: 3600 });
}

export function revokeInvite(inviteId: string, signal: AbortSignal) {
  return request('/invites/' + id(inviteId) + '/revoke', signal, value => {
    const data = record(value);
    if (data.invite_id !== inviteId) invalid();
    return date(data.revoked_at);
  }, {});
}
