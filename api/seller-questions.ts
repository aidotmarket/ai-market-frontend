import { date, id, invalid, list, nullable, only, record, request, revision, text } from './provisional-request';

const seller = '/seller';
const provenance = 'untrusted_agent_origin';
const limit = 20;

function preference(value: unknown) {
  const data = record(value);
  if (typeof data.opt_in !== 'boolean') return invalid();
  return data.opt_in;
}

export function getPreference(signal: AbortSignal) {
  return request(seller + '/relay-preference', signal, preference, { seller: true });
}

export function setPreference(optIn: boolean, signal: AbortSignal) {
  return request(seller + '/relay-preference', signal, value => {
    const result = preference(value);
    if (result !== optIn) invalid();
    return result;
  }, { seller: true, method: 'PUT', body: { opt_in: optIn } });
}

function state(value: unknown): 'pending' | 'answered' | 'closed' | 'blocked' {
  if (value === 'pending' || value === 'answered' || value === 'closed' || value === 'blocked') return value;
  return invalid();
}

function summary(data: Record<string, unknown>) {
  if (data.provenance_class !== provenance) invalid();
  only(data.warnings, provenance);
  return {
    id: id(data.thread_id),
    listing: id(data.listing_id),
    revision: revision(data.listing_revision),
    principal: id(data.principal_id),
    state: state(data.mediation_state),
    verifiedPayer: data.agent_label === 'agent with verified payer',
    updated: date(data.updated_at),
  };
}

function preview(value: unknown) {
  const data = record(value);
  const role = data.author_role;
  const author: 'agent' | 'seller' | 'system_facts' | 'unknown' =
    role === 'agent' || role === 'seller' || role === 'system_facts' ? role : 'unknown';
  return { author, body: text(data.body_sanitized) };
}

function item(value: unknown) {
  const data = record(value);
  return {
    ...summary(data),
    title: nullable(data.listing_title ?? null, text),
    slug: nullable(data.listing_slug ?? null, text),
    latest: nullable(data.latest_message, preview),
  };
}

function cursor(value: unknown) {
  const result = text(value);
  if (!result || result.length > 512 || /[\p{Cc}\p{Cf}\p{White_Space}]/u.test(result)) invalid();
  return result;
}

function inbox(value: unknown) {
  const data = record(value);
  const threads = list(data.threads, item);
  const next = nullable(data.cursor, cursor);
  if (threads.length > limit || new Set(threads.map(row => row.id)).size !== threads.length ||
      typeof data.has_more !== 'boolean' || (data.has_more && (!next || !threads.length))) invalid();
  return { threads, next: data.has_more ? next : null };
}

export type Question = ReturnType<typeof item>;
export type Inbox = ReturnType<typeof inbox>;

export function getThreads(after: string | null, signal: AbortSignal) {
  const query = new URLSearchParams({ limit: String(limit) });
  if (after !== null) query.set('cursor', cursor(after));
  return request(seller + '/threads?' + query, signal, inbox, { seller: true });
}

function message(value: unknown) {
  const data = record(value);
  if (data.provenance_class !== provenance) invalid();
  nullable(data.template_id, text);
  return { ...preview(data), id: id(data.id), created: date(data.created_at) };
}

function matchingSummary(data: Record<string, unknown>, row: Question) {
  const result = summary(data);
  if (result.id !== row.id || result.listing !== row.listing ||
      result.principal !== row.principal || result.revision !== row.revision) invalid();
  return result;
}

function threadPath(row: Question) {
  return seller + '/threads/' + id(row.id);
}

export function getThread(row: Question, signal: AbortSignal) {
  return request(threadPath(row), signal, value => {
    const data = record(value);
    const messages = list(data.messages, message);
    if (new Set(messages.map(entry => entry.id)).size !== messages.length) invalid();
    const { reported = false } = data;
    if (typeof reported !== 'boolean') return invalid();
    return { ...matchingSummary(data, row), messages, reported };
  }, { seller: true });
}

export type Thread = Awaited<ReturnType<typeof getThread>>;

export type ReportReason = 'spam' | 'misleading' | 'abusive' | 'other';

export function reportThread(row: Question, reason: ReportReason, signal: AbortSignal) {
  return request(threadPath(row) + '/report', signal, value => {
    const data = record(value);
    const reference = text(data.reference);
    if (data.thread_id !== row.id || data.reported !== true || !/^T-\d{4}-\d{6,}$/.test(reference)) invalid();
    return reference;
  }, { seller: true, body: { reason } });
}

export function replyToThread(row: Question, body: string, key: string, signal: AbortSignal) {
  if (!body.trim() || [...body].length > 500 || !/^[A-Za-z0-9_-]{1,128}$/.test(key)) throw 'invalid';
  return request(threadPath(row) + '/reply', signal, value => {
    const data = record(value);
    if (data.mode !== 'seller_relay' || data.thread_id !== row.id || data.listing_revision !== row.revision) invalid();
    return { message: id(data.message_id), state: state(data.mediation_state) };
  }, { seller: true, body: { body, idempotency_key: key } });
}

export function closeThread(row: Question, signal: AbortSignal) {
  return request(threadPath(row) + '/close', signal, value => {
    const result = matchingSummary(record(value), row);
    if (result.state !== 'closed' && result.state !== 'blocked') invalid();
    return result;
  }, { seller: true, method: 'POST' });
}

export function blockAgent(row: Question, signal: AbortSignal) {
  return request(seller + '/block-principal', signal, value => {
    if (record(value).principal_id !== row.principal) invalid();
  }, { seller: true, body: { principal_id: id(row.principal) } });
}
