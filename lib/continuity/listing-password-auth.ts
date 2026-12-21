'use client';

import { clearRetiredCheckpoint, readRestoreCredential } from './checkpoint';
import type { ListingScope } from './listing';
import { LISTING_TAB_FENCE, readListingDiscovery } from './listing-admission-discovery';
import { httpsOrigin } from './listing-admission-http';
import { loadListingReturnJournal, retireListingReturnJournal } from './listing-return-journal';
import type { ListingClockBounds } from './listing-server-clock';

export const LISTING_REVOKED_FLOWS = 'ai-market:listing-revoked:v1';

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
const maxRevokedEntries = 32;

export function isListingContinuityEnabled(): boolean {
  return process.env.NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED === 'true';
}

export function isListingPasswordReturnEnabled(): boolean {
  return isListingContinuityEnabled() && process.env.NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED === 'true';
}

export function readListingContinuityDeployment(): ListingContinuityDeployment | undefined {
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
