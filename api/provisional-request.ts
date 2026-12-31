import { agentPagesEnabled, sellerQuestionsEnabled } from '@/lib/agent-pages';
import { isLegacyActionAuthError } from '@/lib/action-auth-error';
import { accessTokenSessionClaims, authSessionOwner } from '@/lib/auth-session-owner';
import { LISTING_UUID } from '@/lib/listing-http-status';
import { sessionCsrf } from '@/lib/session-csrf';
import { useAuthStore } from '@/store/auth';

const origin = typeof process === 'undefined' ? undefined : process.env.NEXT_PUBLIC_API_URL;
const base = (origin || 'http://localhost:8000') + '/api/v1/provisional';
export const invalid = () => { throw new Error('Invalid response'); };

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
}

export function text(value: unknown) {
  if (typeof value !== 'string') return invalid();
  return value;
}

export function id(value: unknown) {
  const result = text(value);
  if (!LISTING_UUID.test(result)) return invalid();
  return result;
}

export function revision(value: unknown) {
  const result = text(value);
  if (!result || [...result].length > 128 || /[\p{White_Space}\p{Cc}]/u.test(result)) invalid();
  return result;
}

export function count(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return invalid();
  return value;
}

export function date(value: unknown) {
  const result = text(value);
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(result) ||
      !Number.isFinite(Date.parse(result)) || new Date(result.slice(0, 10)).toISOString().slice(0, 10) !== result.slice(0, 10)) {
    return invalid();
  }
  return result;
}

export function nullable<T>(value: unknown, parse: (value: unknown) => T) {
  return value === null ? null : parse(value);
}

export function list<T>(value: unknown, parse: (value: unknown) => T) {
  if (!Array.isArray(value)) return invalid();
  return value.map(parse);
}

export function only(value: unknown, expected: string) {
  if (!Array.isArray(value) || value.length !== 1 || value[0] !== expected) invalid();
}

export type Failure = 'unavailable' | 'sign-in' | 'rate-limited' | 'offline' | 'unknown' | 'error';
export type SellerFailure = Failure | 'conflict' | 'invalid' | 'unauthorized';

// Browser consistency check only. The backend authenticates the bearer.
export function agentSessionId(token: string, userId: string) {
  if (!userId || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) return null;
  const claims = accessTokenSessionClaims(token);
  return claims?.sub === userId && typeof claims.session_id === 'string' && claims.session_id.trim()
    ? claims.session_id : null;
}

type Options = {
  seller?: boolean;
  method?: 'GET' | 'POST' | 'PUT';
  body?: object;
  ticket?: string;
};

export async function request<T>(
  path: string, signal: AbortSignal, parse: (value: unknown, userId: string) => T,
  { seller = false, body, ticket, method = body ? 'POST' : 'GET' }: Options = {},
): Promise<T> {
  const { token, user, hydrated, isLoading, isAuthenticated } = useAuthStore.getState();
  const owner = authSessionOwner();
  const enabled = seller ? sellerQuestionsEnabled() && user?.role === 'seller' && user.status === 'active'
    : agentPagesEnabled();
  if (!enabled || !token || !user?.email_verified_at || !hydrated ||
      isLoading || !isAuthenticated || signal.aborted || !agentSessionId(token, user.id)) throw 'error';
  const write = method !== 'GET';
  const headers: Record<string, string> = { Authorization: 'Bearer ' + token };
  if (ticket) headers['X-Claim-Ticket'] = ticket;
  if (body) headers['Content-Type'] = 'application/json';
  if (write) headers['X-CSRF-Token'] = sessionCsrf(token);

  let response: Response;
  try {
    response = await fetch(base + path, {
      method, headers, body: body && JSON.stringify(body),
      credentials: 'include', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    });
  } catch {
    // Never propagate transport errors, headers or response content to the UI.
    throw write ? 'unknown' : 'error';
  }
  const data = await response.json().catch(() => undefined);
  const current = useAuthStore.getState();
  if (signal.aborted || current.user?.id !== user.id ||
      authSessionOwner() !== owner || (seller && current.user.role !== 'seller')) throw 'error';
  // A refresh may have finished while the 401 was in flight. Let the seller
  // retry the read with the new credential, even for a refused write.
  if (seller && response.status === 401) throw 'unauthorized';
  if (current.token !== token) throw write ? 'unknown' : 'error';
  if (!response.ok) {
    if (response.status === 404) throw 'unavailable';
    if (response.status === 401) throw 'sign-in';
    if (response.status === 429) throw 'rate-limited';
    if (response.status === 503 && (seller || data?.detail?.code === 'provisional_unavailable')) throw 'offline';
    if (response.status === 403 && (seller || isLegacyActionAuthError({ response: { data } }))) throw 'sign-in';
    if (seller && response.status === 409) throw 'conflict';
    if (seller && response.status === 422) throw 'invalid';
    throw write ? 'unknown' : 'error';
  }
  try {
    return parse(data, user.id);
  } catch {
    throw write ? 'unknown' : 'error';
  }
}
