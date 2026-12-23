'use client';

import { clearRetiredCheckpoint, readRestoreCredential, scopeMatches } from './checkpoint';
import { validateListingRedirect } from '@/lib/redirect';
import type { ListingScope } from './listing';
import { LISTING_TAB_FENCE, readListingDiscovery } from './listing-admission-discovery';
import { canonicalUUID, httpsOrigin } from './listing-admission-http';
import { loadListingReturnJournal, retireListingReturnJournal } from './listing-return-journal';
import type { ListingClockBounds } from './listing-server-clock';

export const LISTING_REVOKED_FLOWS = 'ai-market:listing-revoked:v1';
export const LISTING_WRITER_JOURNAL = 'ai-market:listing-writer:v1';
export const LISTING_PASSWORD_SIGNUP_TRANSITION = 'ai-market:listing-password-signup:v1';

export const LISTING_FLOW_GRANT_HEADER = 'X-Listing-Flow-Grant';
export const LISTING_RETURN_FLOW_HEADER = 'X-Listing-Return-Flow';
export const LISTING_RETURN_LISTING_HEADER = 'X-Listing-Return-Listing';
export const LISTING_RETURN_DESTINATION_HEADER = 'X-Listing-Return-Destination';
export const LISTING_RETURN_ATTEMPT_HEADER = 'X-Listing-Return-Attempt';

export type ListingPasswordAuthRoute = 'login' | 'register' | '2fa/verify';

export type ListingReturnAuthHeaders = Readonly<{
  'X-Listing-Flow-Grant': string;
  'X-Listing-Return-Flow': string;
  'X-Listing-Return-Listing': string;
  'X-Listing-Return-Destination': string;
  'X-Listing-Return-Attempt': string;
}>;

export const DEFAULT_LISTING_CLOCK_BOUNDS: ListingClockBounds = Object.freeze({
  maxRoundTripMs: 5_000,
  maxSampleAgeMs: 3_600_000,
  maxWallDivergenceMs: 1_000,
  maxElapsedErrorMs: 10,
  maxElapsedDriftPpm: 500,
  maxServerSkewMs: 250,
});

export type ListingContinuityDeployment = Readonly<{
  marketplaceOrigin: string;
  apiOrigin: string;
  clock: ListingClockBounds;
}>;

const uuid4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const hex64 = /^[a-f0-9]{64}$/;
const preAuthFormat = /^[\x21-\x7e]{1,4096}$/;
const maxRevokedEntries = 32;

let stagedPasswordTwoFactor: Readonly<{
  preAuthToken: string;
  flowId: string;
  listingId: string;
  destination: string;
  attemptId: string;
}> | null = null;

export function isListingContinuityEnabled(): boolean {
  return process.env.NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED === 'true';
}

export function isListingPasswordReturnEnabled(): boolean {
  return isListingContinuityEnabled() && process.env.NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED === 'true';
}

export function readListingContinuityDeployment(): ListingContinuityDeployment | undefined {
  if (!isListingContinuityEnabled()) return;
  const marketplaceOrigin = (process.env.NEXT_PUBLIC_SITE_URL ?? '').trim();
  const apiOrigin = (process.env.NEXT_PUBLIC_API_URL ?? '').trim();
  if (!httpsOrigin(marketplaceOrigin) || !httpsOrigin(apiOrigin)) return;
  return Object.freeze({
    marketplaceOrigin,
    apiOrigin,
    clock: DEFAULT_LISTING_CLOCK_BOUNDS,
  });
}

export function exactListingAuthRedirect(loc: Pick<Location, 'search' | 'hash'>, destination: string): boolean {
  return !loc.hash && new URLSearchParams(loc.search).toString() === new URLSearchParams({ redirect: destination }).toString();
}

export function clearListingPasswordTwoFactorReturn(preAuthToken?: string): void {
  if (preAuthToken === undefined || stagedPasswordTwoFactor?.preAuthToken === preAuthToken) {
    stagedPasswordTwoFactor = null;
  }
}

export function stageListingPasswordTwoFactorReturn(
  preAuthToken: string,
  headers: ListingReturnAuthHeaders,
): void {
  if (!isListingPasswordReturnEnabled()
    || typeof preAuthToken !== 'string'
    || !preAuthFormat.test(preAuthToken)
    || !hex64.test(headers[LISTING_FLOW_GRANT_HEADER])
    || !uuid4.test(headers[LISTING_RETURN_FLOW_HEADER])
    || !canonicalUUID.test(headers[LISTING_RETURN_LISTING_HEADER])
    || !headers[LISTING_RETURN_DESTINATION_HEADER]
    || validateListingRedirect(headers[LISTING_RETURN_DESTINATION_HEADER]) !== headers[LISTING_RETURN_DESTINATION_HEADER]
    || !hex64.test(headers[LISTING_RETURN_ATTEMPT_HEADER])) {
    stagedPasswordTwoFactor = null;
    return;
  }
  stagedPasswordTwoFactor = Object.freeze({
    preAuthToken,
    flowId: headers[LISTING_RETURN_FLOW_HEADER],
    listingId: headers[LISTING_RETURN_LISTING_HEADER],
    destination: headers[LISTING_RETURN_DESTINATION_HEADER],
    attemptId: headers[LISTING_RETURN_ATTEMPT_HEADER],
  });
}

type SignupTransitionRecord = Readonly<{
  version: 1;
  flowId: string;
  listingId: string;
  destination: string;
  attemptId: string;
  phase: 'expected' | 'open';
}>;

function readSignupTransition(storage: Pick<Storage, 'getItem'>): SignupTransitionRecord | undefined {
  try {
    const raw = storage.getItem(LISTING_PASSWORD_SIGNUP_TRANSITION);
    if (!raw || raw.length > 4096) return;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return;
    const rec = parsed as Record<string, unknown>;
    if (Object.keys(rec).length !== 6
      || rec.version !== 1
      || typeof rec.flowId !== 'string' || !uuid4.test(rec.flowId)
      || typeof rec.listingId !== 'string' || !canonicalUUID.test(rec.listingId)
      || typeof rec.destination !== 'string' || !rec.destination || /[?#]/.test(rec.destination)
      || validateListingRedirect(rec.destination) !== rec.destination
      || typeof rec.attemptId !== 'string' || !hex64.test(rec.attemptId)
      || (rec.phase !== 'expected' && rec.phase !== 'open')) {
      return;
    }
    return {
      version: 1,
      flowId: rec.flowId,
      listingId: rec.listingId,
      destination: rec.destination,
      attemptId: rec.attemptId,
      phase: rec.phase,
    };
  } catch {
    return;
  }
}

export function clearListingPasswordSignupTransition(
  storage?: Pick<Storage, 'removeItem'>,
): void {
  try {
    const target = storage ?? (typeof window !== 'undefined' ? window.sessionStorage : undefined);
    target?.removeItem(LISTING_PASSWORD_SIGNUP_TRANSITION);
  } catch {
    // Callers fail closed when transition state is unreadable or absent.
  }
}

export function stageListingPasswordSignupTransition(destination: string | null): boolean {
  if (!isListingPasswordReturnEnabled() || !destination || /[?#]/.test(destination)
    || validateListingRedirect(destination) !== destination) return false;
  const deployment = readListingContinuityDeployment();
  if (!deployment || typeof window === 'undefined' || typeof document === 'undefined'
    || document.visibilityState !== 'visible') return false;
  const loc = window.location;
  if (!loc || loc.origin !== deployment.marketplaceOrigin || loc.pathname !== '/login'
    || !exactListingAuthRedirect(loc, destination)) return false;
  try {
    const storage = window.sessionStorage;
    if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') return false;
    const discovery = readListingDiscovery(storage.getItem(LISTING_TAB_FENCE));
    if (!discovery || isListingFlowRevoked(storage, discovery.scope)) return false;
    const loaded = loadListingReturnJournal(storage, discovery, true);
    if (loaded.status !== 'found' || loaded.record.phase !== 'prepared'
      || !scopeMatches(loaded.record.scope, discovery.scope)) return false;
    const journal = loaded.record;
    if (journal.operation.entry !== 'login' || journal.scope.destination !== destination) return false;
    const { flowId, resourceId } = journal.scope;
    const { attemptId } = journal.receipt;
    if (!uuid4.test(flowId) || !canonicalUUID.test(resourceId) || !hex64.test(attemptId)) return false;
    const encoded = JSON.stringify({
      version: 1,
      flowId,
      listingId: resourceId,
      destination,
      attemptId,
      phase: 'expected',
    } satisfies SignupTransitionRecord);
    storage.setItem(LISTING_PASSWORD_SIGNUP_TRANSITION, encoded);
    return storage.getItem(LISTING_PASSWORD_SIGNUP_TRANSITION) === encoded;
  } catch {
    return false;
  }
}

export function syncListingPasswordSignupTransition(options: {
  mode: 'promote-open' | 'keep-open' | 'keep-expected' | 'clear';
}): void {
  if (!isListingPasswordReturnEnabled()) return;
  if (typeof window === 'undefined') return;
  if (options.mode === 'clear') {
    clearListingPasswordSignupTransition();
    return;
  }
  try {
    const storage = window.sessionStorage;
    if (!storage || typeof storage.getItem !== 'function') return;
    const existing = readSignupTransition(storage);
    if (!existing) return;
    const deployment = readListingContinuityDeployment();
    const loc = window.location;
    const discovery = readListingDiscovery(storage.getItem(LISTING_TAB_FENCE));
    if (!deployment || !loc || loc.origin !== deployment.marketplaceOrigin
      || !discovery || isListingFlowRevoked(storage, discovery.scope)) {
      clearListingPasswordSignupTransition(storage);
      return;
    }
    const loaded = loadListingReturnJournal(storage, discovery, true);
    if (loaded.status !== 'found' || loaded.record.phase !== 'prepared'
      || !scopeMatches(loaded.record.scope, discovery.scope)
      || loaded.record.operation.entry !== 'login'
      || loaded.record.scope.flowId !== existing.flowId
      || loaded.record.scope.resourceId !== existing.listingId
      || loaded.record.scope.destination !== existing.destination
      || loaded.record.receipt.attemptId !== existing.attemptId
      || !exactListingAuthRedirect(loc, existing.destination)) {
      clearListingPasswordSignupTransition(storage);
      return;
    }
    if (options.mode === 'keep-expected') {
      if (loc.pathname !== '/login' || existing.phase !== 'expected') {
        clearListingPasswordSignupTransition(storage);
      }
      return;
    }
    if (loc.pathname !== '/register') {
      clearListingPasswordSignupTransition(storage);
      return;
    }
    if (options.mode === 'keep-open') {
      if (existing.phase !== 'open') {
        clearListingPasswordSignupTransition(storage);
      }
      return;
    }
    if (existing.phase === 'expected') {
      const promoted = JSON.stringify({ ...existing, phase: 'open' } satisfies SignupTransitionRecord);
      storage.setItem(LISTING_PASSWORD_SIGNUP_TRANSITION, promoted);
    }
  } catch {
    clearListingPasswordSignupTransition();
  }
}

export function isListingPasswordSignupTransitionOpen(
  storage: Pick<Storage, 'getItem'>,
  scope: Pick<ListingScope, 'flowId' | 'resourceId' | 'destination'>,
  attemptId: string,
): boolean {
  const existing = readSignupTransition(storage);
  return Boolean(
    existing
      && existing.phase === 'open'
      && existing.flowId === scope.flowId
      && existing.listingId === scope.resourceId
      && existing.destination === scope.destination
      && existing.attemptId === attemptId,
  );
}

export function resolveListingPasswordAuthHeaders(
  route: ListingPasswordAuthRoute,
  options: { preAuthToken?: string; anonymous?: boolean } = {},
): ListingReturnAuthHeaders | undefined {
  if (options.anonymous === false || !isListingPasswordReturnEnabled()) return;
  const deployment = readListingContinuityDeployment();
  if (!deployment) return;
  if (typeof window === 'undefined' || typeof document === 'undefined' || document.visibilityState !== 'visible') return;
  const loc = window.location;
  if (!loc || loc.origin !== deployment.marketplaceOrigin) return;

  const expectedPathname = route === 'register' ? '/register' : '/login';
  if (loc.pathname !== expectedPathname) return;

  if (route === '2fa/verify') {
    if (!stagedPasswordTwoFactor
      || typeof options.preAuthToken !== 'string'
      || stagedPasswordTwoFactor.preAuthToken !== options.preAuthToken) return;
  }

  try {
    const storage = window.sessionStorage;
    if (!storage || typeof storage.getItem !== 'function') return;
    const discovery = readListingDiscovery(storage.getItem(LISTING_TAB_FENCE));
    if (!discovery || isListingFlowRevoked(storage, discovery.scope)) return;
    const loaded = loadListingReturnJournal(storage, discovery, true);
    if (loaded.status !== 'found' || loaded.record.phase !== 'prepared'
      || !scopeMatches(loaded.record.scope, discovery.scope)) return;
    const journal = loaded.record;
    const { destination, flowId, resourceId } = journal.scope;
    const { attemptId } = journal.receipt;
    if (!destination || /[?#]/.test(destination) || validateListingRedirect(destination) !== destination
      || !exactListingAuthRedirect(loc, destination)) return;
    if (route === 'register') {
      const loginToRegisterAuthorized = journal.operation.entry === 'login'
        && isListingPasswordSignupTransitionOpen(storage, journal.scope, attemptId);
      if (journal.operation.entry !== 'register' && !loginToRegisterAuthorized) return;
    }
    if (route === 'login' && journal.operation.entry !== 'login' && journal.operation.entry !== 'register') return;
    if (!uuid4.test(flowId) || !canonicalUUID.test(resourceId) || !hex64.test(attemptId)) return;
    if (route === '2fa/verify' && stagedPasswordTwoFactor && (
      stagedPasswordTwoFactor.flowId !== flowId
      || stagedPasswordTwoFactor.listingId !== resourceId
      || stagedPasswordTwoFactor.destination !== destination
      || stagedPasswordTwoFactor.attemptId !== attemptId
    )) return;
    const credentialRead = readRestoreCredential(storage, journal.scope);
    if (credentialRead.status !== 'found' || !hex64.test(credentialRead.credential)) return;
    return Object.freeze({
      [LISTING_FLOW_GRANT_HEADER]: credentialRead.credential,
      [LISTING_RETURN_FLOW_HEADER]: flowId,
      [LISTING_RETURN_LISTING_HEADER]: resourceId,
      [LISTING_RETURN_DESTINATION_HEADER]: destination,
      [LISTING_RETURN_ATTEMPT_HEADER]: attemptId,
    });
  } catch {
    return;
  }
}

/** Companion backend code: returned only with 403 when the correlated registration was refused before any account was created. */
export const LISTING_CONTINUITY_PRECOMMIT_REFUSED = 'continuity_precommit_refused';

/**
 * True only for the definite pre-commit continuity refusal: HTTP 403 with JSON
 * {"error":"unavailable","code":"continuity_precommit_refused"} with exactly those two keys.
 * Timeouts, network errors, 5xx, other 403 bodies (including that body with any extra field) and
 * every ordinary denial are not refusals and must never be retried.
 */
export function isListingContinuityPrecommitRefusal(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('response' in error)) return false;
  const response = (error as { response?: unknown }).response;
  if (typeof response !== 'object' || response === null) return false;
  const { status, data } = response as { status?: unknown; data?: unknown };
  if (status !== 403 || typeof data !== 'object' || data === null || Array.isArray(data)) return false;
  const proto = Object.getPrototypeOf(data);
  if (proto !== Object.prototype && proto !== null) return false;
  const keys = Reflect.ownKeys(data);
  if (keys.length !== 2 || !keys.includes('error') || !keys.includes('code')) return false;
  const body = data as Record<string, unknown>;
  return body.error === 'unavailable' && body.code === LISTING_CONTINUITY_PRECOMMIT_REFUSED;
}

/**
 * Retires the exact prepared attempt whose correlated registration the backend definitively refused
 * before commit. Tab-local only: the sealed snapshot and the server source stay intact (no revoke call),
 * so a later fresh attempt can still start, while the stale attempt can no longer correlate, hand off,
 * or release a key.
 */
export function retireListingPasswordRegistrationAttempt(headers: ListingReturnAuthHeaders): void {
  clearListingPasswordTwoFactorReturn();
  if (typeof window === 'undefined') return;
  try {
    const storage = window.sessionStorage;
    clearListingPasswordSignupTransition(storage);
    const discovery = readListingDiscovery(storage.getItem(LISTING_TAB_FENCE));
    if (!discovery) return;
    const loaded = loadListingReturnJournal(storage, discovery, true);
    if (loaded.status !== 'found' || loaded.record.phase !== 'prepared') return;
    const { scope } = loaded.record;
    if (scope.flowId !== headers[LISTING_RETURN_FLOW_HEADER]
      || scope.resourceId !== headers[LISTING_RETURN_LISTING_HEADER]
      || scope.destination !== headers[LISTING_RETURN_DESTINATION_HEADER]
      || loaded.record.receipt.attemptId !== headers[LISTING_RETURN_ATTEMPT_HEADER]) return;
    retireListingReturnJournal(storage, discovery, loaded.raw);
  } catch {
    // The uncorrelated retry carries no continuity headers whether or not tab storage is writable.
  }
}

type RevokedLedger = {
  version: 1;
  flows: string[];
  visits: string[];
};

function readRevokedLedger(storage: Pick<Storage, 'getItem'>): RevokedLedger {
  try {
    const raw = storage.getItem(LISTING_REVOKED_FLOWS);
    if (!raw || raw.length > 8192) return { version: 1, flows: [], visits: [] };
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null
      || (parsed as { version?: unknown }).version !== 1
      || !Array.isArray((parsed as { flows?: unknown }).flows)
      || !Array.isArray((parsed as { visits?: unknown }).visits)) {
      return { version: 1, flows: [], visits: [] };
    }
    const flows = (parsed as { flows: unknown[] }).flows
      .filter((id): id is string => typeof id === 'string' && uuid4.test(id))
      .slice(-maxRevokedEntries);
    const visits = (parsed as { visits: unknown[] }).visits
      .filter((id): id is string => typeof id === 'string' && hex64.test(id))
      .slice(-maxRevokedEntries);
    return { version: 1, flows, visits };
  } catch {
    return { version: 1, flows: [], visits: [] };
  }
}

export function isListingFlowRevoked(
  storage: Pick<Storage, 'getItem'>,
  scope: Pick<ListingScope, 'flowId' | 'visitId'>,
): boolean {
  const ledger = readRevokedLedger(storage);
  return ledger.flows.includes(scope.flowId) || ledger.visits.includes(scope.visitId);
}

export function recordListingFlowRevoked(
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  scope: Pick<ListingScope, 'flowId' | 'visitId'>,
): void {
  try {
    const ledger = readRevokedLedger(storage);
    const flows = ledger.flows.includes(scope.flowId)
      ? ledger.flows
      : [...ledger.flows, scope.flowId].slice(-maxRevokedEntries);
    const visits = ledger.visits.includes(scope.visitId)
      ? ledger.visits
      : [...ledger.visits, scope.visitId].slice(-maxRevokedEntries);
    storage.setItem(LISTING_REVOKED_FLOWS, JSON.stringify({ version: 1, flows, visits } satisfies RevokedLedger));
  } catch {
    // Callers maintain an in-memory revocation fence alongside tab storage.
  }
}

export function revokeListingTabContinuity(
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
): void {
  clearListingPasswordTwoFactorReturn();
  clearListingPasswordSignupTransition(storage);
  try {
    storage.removeItem(LISTING_WRITER_JOURNAL);
  } catch { /* Storage unavailability still leaves the in-memory revocation fence active. */ }
  try {
    const discovery = readListingDiscovery(storage.getItem(LISTING_TAB_FENCE));
    if (!discovery) return;
    recordListingFlowRevoked(storage, discovery.scope);
    const credentialRead = readRestoreCredential(storage, discovery.scope);
    if (credentialRead.status === 'found') {
      clearRetiredCheckpoint({
        scope: discovery.scope,
        storage,
        authorization: () => ({ status: 'revoked' }),
      }, credentialRead.credential);
    }
    const loaded = loadListingReturnJournal(storage, discovery, true);
    if (loaded.status === 'found') {
      retireListingReturnJournal(storage, discovery, loaded.raw);
    }
  } catch {
    // Storage unavailability still leaves the in-memory revocation fence active.
  }
}
