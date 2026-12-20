'use client';

import axios, { type AxiosAdapter, type AxiosError, type AxiosInstance, type InternalAxiosRequestConfig } from 'axios';
import { useAuthStore } from '@/store/auth';
import { authSessionOwner, advanceAuthSessionOwner, assertAuthSessionOwner, isAuthSessionOwner } from '@/lib/auth-session-owner';
import { sessionCsrf } from '@/lib/session-csrf';
import { PENDING_ACTION_CONTINUATION } from '@/lib/redirect';
import { loginNavigation, loginRedirectTarget } from '@/lib/enterprise-settlement-login-return';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';

export const api = axios.create({
  baseURL: `${API_URL}/api/v1`,
  headers: { 'Content-Type': 'application/json' },
  withCredentials: true,
});

let refreshFlight: { owner: number; promise: Promise<string> } | null = null;
let recoveryRefresh: { lease: object; owner: number } | null = null;
const hasRecoveryRefresh = () => recoveryRefresh?.owner === authSessionOwner();

// All refresh transports, including the one-use support lease, register here.
function startRefreshFlight(owner: number, run: () => Promise<string>): Promise<string> {
  if (refreshFlight?.owner === owner) return refreshFlight.promise;
  const promise = run().finally(() => {
    if (refreshFlight?.promise === promise) refreshFlight = null;
  });
  refreshFlight = { owner, promise };
  return promise;
}

// Admission can wait on an existing rotation without requesting another one.
export function currentSessionRefresh(owner = authSessionOwner()): Promise<string> | null {
  assertAuthSessionOwner(owner);
  return refreshFlight?.owner === owner ? refreshFlight.promise : null;
}

// Acquire before start admission. An existing flight may already have retried;
// neither joining it nor waiting for it can grant a single-attempt permission.
export function reserveRecoveryRefresh(assertCurrent: () => void) {
  assertCurrent();
  if (currentSessionRefresh() || hasRecoveryRefresh()) throw new Error('Session refresh already in progress');
  const lease = {}, owner = authSessionOwner(), principal = useAuthStore.getState().user?.id;
  recoveryRefresh = { lease, owner };
  let consumed = false;
  let pending = false, releaseRequested = false;
  return {
    refresh: async () => {
      assertCurrent(); assertAuthSessionOwner(owner);
      if (recoveryRefresh?.lease !== lease || consumed || currentSessionRefresh(owner) || !principal || useAuthStore.getState().user?.id !== principal)
        throw new Error('Recovery refresh superseded');
      consumed = true;
      pending = true;
      const promise = startRefreshFlight(owner, () => refreshAccessTokenRequest(owner, assertCurrent)).finally(() => {
        pending = false;
        if (releaseRequested && recoveryRefresh?.lease === lease) recoveryRefresh = null;
      });
      const token = await promise;
      assertAuthSessionOwner(owner);
      if (useAuthStore.getState().user?.id !== principal) throw new Error('Recovery owner changed');
      return token;
    },
    release: () => { releaseRequested = true; if (!pending && recoveryRefresh?.lease === lease) recoveryRefresh = null; },
  };
}

export type OwnedRequest = InternalAxiosRequestConfig & {
  _authOwner?: number;
  _authToken?: string | null;
  _retry?: boolean;
  skipAuthReplay?: boolean;
  refreshAuthWithoutReplay?: boolean;
  _authRefreshedWithoutReplay?: boolean;
  onAuthRefreshWait?: () => void;
};

export function observeListingSourceDispatch(observe: (usesCurrentCredential: boolean) => void): AxiosAdapter {
  const adapter = api.defaults.adapter;
  return (request: OwnedRequest) => {
    const send = axios.getAdapter(adapter);
    // The in-process adapter survives Axios replay. Session admission unwraps
    // its refresh wait and rebinds credentials before invoking this adapter.
    if (request.method === 'get' && request.url === '/seller-workspace/listing-source') {
      try {
        const { _authOwner, _authToken } = request;
        observe(!!_authToken && _authOwner !== undefined && isAuthSessionOwner(_authOwner) &&
          _authToken === useAuthStore.getState().token && request.headers.get('Authorization') === `Bearer ${_authToken}`);
      } catch {
        // Crash reporting must not interfere with an ordinary source read.
      }
    }
    return send(request);
  };
}

const DEFAULT_REFRESH_RETRY_SECONDS = 60;
const MAX_REFRESH_RETRY_SECONDS = 60;
const IMF_FIXDATE_PATTERN =
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/i;
const RFC850_DATE_PATTERN =
  /^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), \d{2}-(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-\d{2} \d{2}:\d{2}:\d{2} GMT$/i;
const ASCTIME_DATE_PATTERN =
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (?: \d|\d{2}) \d{2}:\d{2}:\d{2} \d{4}$/i;

function isHttpDate(value: string): boolean {
  return (
    IMF_FIXDATE_PATTERN.test(value) ||
    RFC850_DATE_PATTERN.test(value) ||
    ASCTIME_DATE_PATTERN.test(value)
  );
}

function getRefreshRetryDelayMs(error: AxiosError): number {
  const headers = error.response?.headers as
    | { get?: (name: string) => unknown; [name: string]: unknown }
    | undefined;
  const rawRetryAfter = headers?.get?.('retry-after') ?? headers?.['retry-after'];

  if (typeof rawRetryAfter !== 'string' && typeof rawRetryAfter !== 'number') {
    return DEFAULT_REFRESH_RETRY_SECONDS * 1000;
  }

  const retryAfter = String(rawRetryAfter).trim();
  let delaySeconds: number;

  if (/^\d+$/.test(retryAfter)) {
    delaySeconds = Number(retryAfter);
  } else {
    if (!isHttpDate(retryAfter)) {
      return DEFAULT_REFRESH_RETRY_SECONDS * 1000;
    }

    const retryAt = Date.parse(retryAfter);
    if (!Number.isFinite(retryAt)) {
      return DEFAULT_REFRESH_RETRY_SECONDS * 1000;
    }
    delaySeconds = Math.ceil((retryAt - Date.now()) / 1000);
  }

  if (!Number.isFinite(delaySeconds)) {
    return DEFAULT_REFRESH_RETRY_SECONDS * 1000;
  }

  return Math.min(MAX_REFRESH_RETRY_SECONDS, Math.max(1, delaySeconds)) * 1000;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRefreshErrorStatus(error: unknown, statuses: readonly number[]): boolean {
  return axios.isAxiosError(error) && statuses.includes(error.response?.status ?? 0);
}

function redirectToLogin(owner: number): void {
  if (typeof window !== 'undefined') {
    const { pathname, search, hash } = window.location;
    if (pathname === '/login') return;
    // These route guards handle auth loss with a history replacement and
    // preserve the return URL. A second redirect here can push another entry.
    if (/^\/(?:dashboard(?:\/|$)|requests\/new\/?$)/.test(pathname)) return;
    // Private mailbox consumption never starts a second sign-in flow.
    if (pathname.replace(/\/$/, '') === '/support/mailbox-account') return;
    // Confirmation owns API admission: a flag-off 404 must stay inert, and an
    // enabled request offers login with its validated continuation intact.
    if (PENDING_ACTION_CONTINUATION.test(pathname + search + hash)) return;
    // Bare /login unless the refused flight's own owner holds a listing-local
    // return for this exact page (Enterprise Wire / Escrow.com only).
    loginNavigation.assign(loginRedirectTarget(owner, pathname));
  }
}

function clearAuthState(): number {
  const { isAuthenticated, token, user, pendingTwoFactor } = useAuthStore.getState();
  // An anonymous refresh refusal does not establish a change of session.
  const owner = isAuthenticated || token || user || pendingTwoFactor
    ? advanceAuthSessionOwner()
    : authSessionOwner();
  useAuthStore.setState({
    user: null,
    token: null,
    isAuthenticated: false,
    pendingTwoFactor: null,
    isLoading: false,
    hydrated: true,
  });
  return owner;
}

async function refreshAccessTokenRequest(owner: number, admission?: () => void): Promise<string> {
  assertAuthSessionOwner(owner);
  admission?.();
  const response = await axios.post<{ access_token: string }>(
    `${API_URL}/api/v1/auth/refresh`,
    {},
    {
      headers: { 'Content-Type': 'application/json' },
      withCredentials: true,
      ...(admission ? { timeout: 15000 } : {}),
    }
  );

  const { access_token } = response.data;

  assertAuthSessionOwner(owner);
  admission?.();
  if (typeof access_token !== 'string' || !access_token) throw new Error('Invalid session refresh');
  useAuthStore.setState({
    token: access_token,
  });

  return access_token;
}

async function refreshAccessTokenWithRetry(owner: number): Promise<string> {
  try {
    return await refreshAccessTokenRequest(owner);
  } catch (error) {
    if (!isRefreshErrorStatus(error, [429])) {
      throw error;
    }

    assertAuthSessionOwner(owner);
    await wait(getRefreshRetryDelayMs(error as AxiosError));
    return refreshAccessTokenRequest(owner);
  }
}

export function refreshAccessToken(previousToken?: string | null): Promise<string> {
  if (hasRecoveryRefresh()) return Promise.reject(new Error('Scoped session recovery in progress'));
  const owner = authSessionOwner();
  if (refreshFlight?.owner === owner) return refreshFlight.promise;
  const currentToken = useAuthStore.getState().token;
  if (previousToken !== undefined && currentToken && previousToken !== currentToken) return Promise.resolve(currentToken);

  return startRefreshFlight(owner, () => refreshAccessTokenWithRetry(owner)
    .catch((error) => {
      if (isAuthSessionOwner(owner) && isRefreshErrorStatus(error, [401, 403])) {
        const hadSession = useAuthStore.getState().isAuthenticated;
        const clearedOwner = clearAuthState();
        if (hadSession && isAuthSessionOwner(clearedOwner)) redirectToLogin(owner);
      }
      throw error;
    }));
}

// Synchronous admission captures ownership before Axios can yield to a login.
// Replays retain their original owner and are checked again before dispatch.
function bindToken(config: OwnedRequest, native: boolean) {
  const token = useAuthStore.getState().token;
  const previous = config._authToken;
  config._authToken = token;
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
    // Keep an explicitly session-bound header in sync when a refresh rebinds the bearer.
    const csrf = config.headers.get('X-CSRF-Token');
    if (native || (csrf && previous && previous !== token && csrf === sessionCsrf(previous))) {
      config.headers.set('X-CSRF-Token', sessionCsrf(token));
    }
  }
}

// Capture ownership synchronously. Only the transport waits, so a same-tick
// logout/login cannot reassign queued requests to the replacement account.
export function admitSessionRequest(config: OwnedRequest, native = false, retainCredentials = false): OwnedRequest {
  config._authOwner ??= authSessionOwner();
  assertAuthSessionOwner(config._authOwner);
  if (!retainCredentials) bindToken(config, native);
  const flight = currentSessionRefresh(config._authOwner);
  if (flight && config.headers.Authorization && config.url !== '/auth/logout' && !config.url?.includes('/recovery/')) {
    const adapter = config.adapter;
    config.adapter = async (request: OwnedRequest) => {
      let pending: Promise<string> | null = flight;
      request.onAuthRefreshWait?.();
      while (pending) {
        await pending;
        assertAuthSessionOwner(request._authOwner!);
        pending = currentSessionRefresh(request._authOwner);
      }
      if (request.signal?.aborted) throw new axios.CanceledError();
      if (retainCredentials) {
        if (request.headers.Authorization !== `Bearer ${useAuthStore.getState().token}`) throw new Error('SESSION_CHANGED');
      } else bindToken(request, native);
      request.adapter = adapter;
      return axios.getAdapter(adapter)(request);
    };
  }
  return config;
}
api.interceptors.request.use(config => admitSessionRequest(config),
  (error: unknown) => { throw error; }, { synchronous: true });

// Raw native GET callers need the same bounded replay as nativeRead. Native
// decisions deliberately keep their explicit review/CSRF contract and no replay.
export function installNativeReadAuth(client: AxiosInstance) {
  client.interceptors.request.use(config => {
    return admitSessionRequest(config, true, config.method !== 'get');
  }, (error: unknown) => { throw error; }, { synchronous: true });
  client.interceptors.response.use(response => response, async (error: AxiosError) => {
    const request = error.config as OwnedRequest | undefined;
    if (error.response?.status !== 401 || !request || request.method !== 'get' || request._retry
      || hasRecoveryRefresh() || request._authOwner === undefined || !isAuthSessionOwner(request._authOwner)) throw error;
    request._retry = true;
    if (!useAuthStore.getState().token || request._authToken === useAuthStore.getState().token) await refreshAccessToken();
    assertAuthSessionOwner(request._authOwner);
    return client(request);
  });
}

// Response interceptor: handle 401 with single-flight refresh
api.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const originalRequest = error.config as OwnedRequest | undefined;
    if (!originalRequest || !error.response) {
      return Promise.reject(error);
    }

    // Password login and newsletter subscription report 401s in their forms.
    // Other eligible requests can refresh and retry once.
    if (
      error.response.status === 401 &&
      !hasRecoveryRefresh() &&
      !originalRequest.url?.includes('/recovery/') &&
      !originalRequest._retry &&
      (!originalRequest.skipAuthReplay || (originalRequest.refreshAuthWithoutReplay && originalRequest._authToken)) &&
      !originalRequest.url?.includes('/auth/refresh') &&
      originalRequest.url !== '/auth/login' &&
      originalRequest.url !== '/auth/logout' &&
      originalRequest.url !== '/newsletter-subscribe' &&
      !originalRequest.url?.includes('/auth/2fa/verify')
    ) {
      // Never refresh or replay an action admitted by an earlier lifecycle.
      if (originalRequest._authOwner === undefined || !isAuthSessionOwner(originalRequest._authOwner)) {
        return Promise.reject(error);
      }
      originalRequest._retry = true;

      try {
        // A delayed 401 can arrive after its sibling's flight has settled.
        // Reuse that token; refreshing again would invalidate the sibling's reads.
        const currentToken = useAuthStore.getState().token;
        const newToken = currentToken && currentToken !== originalRequest._authToken
          ? currentToken : await refreshAccessToken();
        assertAuthSessionOwner(originalRequest._authOwner);
        if (originalRequest.skipAuthReplay) {
          originalRequest._authRefreshedWithoutReplay = true;
          return Promise.reject(error);
        }

        if (originalRequest.headers) {
          originalRequest.headers.Authorization = `Bearer ${newToken}`;
        }
        return api(originalRequest);
      } catch (refreshError) {
        return Promise.reject(originalRequest.skipAuthReplay ? error : refreshError);
      }
    }

    return Promise.reject(error);
  }
);
