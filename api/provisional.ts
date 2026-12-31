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
  if (!/^[a-zA-Z0-9._~-]{1,256}$/.test(result) || result === '.' || result === '..') return invalid();
  return result;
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

function review(value: unknown, claimId: string) {
  const data = record(value);
  if (data.claim_id !== claimId || data.requested_import_scope !== 'unpaid_history_only' ||
      data.financial_details_omitted !== true) invalid();
  only(data.warnings, 'untrusted_agent_origin');
  id(data.state);
  const options = record(data.destination_options);
  const organizations = list(options.organizations, entry => {
    const org = record(entry);
    return { id: id(org.id), name: text(org.name) };
  });
  if (new Set(organizations.map(org => org.id)).size !== organizations.length) invalid();
  // Project only the review fields. Extra server data never enters the view.
  return {
    label: nullable(data.label, text),
    created: date(data.created_at),
    expires: date(data.expires_at),
    saved: count(data.saved_listing_count),
    threads: count(data.thread_count),
    listings: list(data.listings, entry => {
      const listing = record(entry);
      count(listing.listing_revision);
      return {
        id: id(listing.listing_id),
        title: listing.title === undefined ? undefined : text(listing.title),
        slug: listing.slug === undefined ? undefined : text(listing.slug),
      };
    }),
    sellers: list(data.sellers, entry => {
      const seller = record(entry);
      id(seller.seller_id);
      return seller.display_name === undefined ? undefined : text(seller.display_name);
    }),
    digest: id(data.review_digest),
    buyer: id(options.buyer_id),
    organizations,
  };
}

function invite(value: unknown) {
  const data = record(value);
  if ('invite_token' in data) invalid();
  only(data.scopes, scope);
  return {
    id: id(data.invite_id),
    label: nullable(data.label, text),
    organization: nullable(data.organization_id, id),
    created: date(data.created_at),
    expires: date(data.expires_at),
    used: nullable(data.used_at, date),
    revoked: nullable(data.revoked_at, date),
  };
}

export type Review = ReturnType<typeof review>;
export type Invite = ReturnType<typeof invite>;

async function request<T>(
  path: string, signal: AbortSignal, parse: (value: unknown) => T,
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
  if (response.status === 404 && path.startsWith('/claims/')) throw 'unavailable';
  if (response.status === 409 && path.endsWith('/confirm')) throw 'changed';
  const data: unknown = await response.json().catch(() => undefined);
  if (signal.aborted || useAuthStore.getState().token !== token) throw 'error';
  if (!response.ok) {
    if (isLegacyActionAuthError({ response: { data } })) throw 'recent';
    if (response.status === 401) throw 'sign-in';
    throw response.status >= 500 && body ? 'unknown' : 'error';
  }
  try {
    return parse(data);
  } catch {
    throw body ? 'unknown' : 'error';
  }
}

export function getReview(claimId: string, ticket: string, signal: AbortSignal) {
  if (!LISTING_UUID.test(claimId)) throw 'unavailable';
  return request('/claims/' + claimId, signal, value => review(value, claimId), undefined, ticket);
}

export function confirmReview(claimId: string, summary: Review, organization: string | null, ticket: string, signal: AbortSignal) {
  if (!LISTING_UUID.test(claimId) || (organization && !summary.organizations.some(org => org.id === organization))) throw 'error';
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
  });
}

export function reverseAttachment(attachmentId: string, signal: AbortSignal) {
  return request('/attachments/' + id(attachmentId) + '/reverse', signal, value => {
    const data = record(value);
    if (data.attachment_id !== attachmentId) invalid();
    id(data.principal_id);
    id(data.status);
    count(data.control_generation);
    nullable(data.restored_expires_at, date);
  }, {});
}

export function getInvites(signal: AbortSignal) {
  return request('/invites', signal, value => {
    const invites = list(value, invite);
    if (new Set(invites.map(item => item.id)).size !== invites.length) invalid();
    return invites;
  });
}

export function createInvite(label: string | null, organization: string | null, signal: AbortSignal) {
  return request('/invites', signal, value => {
    const data = record(value);
    id(data.destination_buyer_id);
    if (data.destination_organization_id !== organization) invalid();
    only(data.scopes, scope);
    const token = text(data.invite_token);
    if (!/^[!-~]+$/.test(token)) invalid();
    return { id: id(data.invite_id), token, expires: date(data.expires_at) };
  }, { scopes: [scope], organization_id: organization, label, ttl_seconds: 3600 });
}

export function revokeInvite(inviteId: string, signal: AbortSignal) {
  return request('/invites/' + id(inviteId) + '/revoke', signal, value => {
    const data = record(value);
    if (data.invite_id !== inviteId) invalid();
    return date(data.revoked_at);
  }, {});
}
