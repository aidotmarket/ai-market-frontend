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
    if (route === 'register' && journal.operation.entry !== 'register') return;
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
