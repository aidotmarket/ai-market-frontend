import { LISTING_UUID } from '@/lib/listing-http-status';
import { count, date, id, invalid, list, nullable, only, record, request, revision, text } from './provisional-request';

export type { Failure } from './provisional-request';

const scope = 'workspace.read';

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
export type Review = ReturnType<typeof review>;
export type Invite = ReturnType<typeof invite>;

const claimCode = /^[A-Za-z0-9_-]{43}$/;
// The backend decodes and re-encodes the 64-byte signature. Only two bits
// of the final base64url character carry data.
export const approvalCode = /^[A-Za-z0-9_-]{85}[AQgw]$/;

export function getReview(claimId: string, ticket: string, signal: AbortSignal) {
  if (!LISTING_UUID.test(claimId) || (ticket && !claimCode.test(ticket))) throw 'unavailable';
  return request('/claims/' + claimId, signal, (value, buyerId) => review(value, claimId, buyerId), { ticket });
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
  }, { body: {
    review_digest: summary.digest,
    destination_buyer_id: summary.buyer,
    destination_organization_id: organization,
    confirm_untrusted_content: true,
    ticket: ticket || null,
    ...(ticket ? {} : { assertion }),
  } });
}

export function reverseAttachment(attachmentId: string, signal: AbortSignal) {
  return request('/attachments/' + id(attachmentId) + '/reverse', signal, value => {
    const data = record(value);
    if (data.attachment_id !== attachmentId) invalid();
    id(data.principal_id);
    if (!['active', 'expired', 'revoked', 'purged'].includes(text(data.status))) invalid();
    count(data.control_generation);
    date(data.restored_expires_at);
  }, { body: {} });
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
  }, { body: { scopes: [scope], organization_id: null, label, ttl_seconds: 3600 } });
}

export function revokeInvite(inviteId: string, signal: AbortSignal) {
  return request('/invites/' + id(inviteId) + '/revoke', signal, value => {
    const data = record(value);
    if (data.invite_id !== inviteId) invalid();
    return date(data.revoked_at);
  }, { body: {} });
}
