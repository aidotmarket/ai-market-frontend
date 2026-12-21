// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://market.example.test/"}

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openCheckpoint } from './checkpoint';
import { encodeListingDiscovery, LISTING_TAB_FENCE } from './listing-admission-discovery';
import {
  exactListingAuthRedirect,
  isListingContinuityEnabled,
  isListingFlowRevoked,
  isListingPasswordReturnEnabled,
  LISTING_REVOKED_FLOWS,
  readListingContinuityDeployment,
  revokeListingTabContinuity,
} from './listing-password-auth';
import { LISTING_RETURN_JOURNAL, saveListingReturnJournal } from './listing-return-journal';

const marketOrigin = 'https://market.example.test';
const apiOrigin = 'https://api.example.test';
const listingId = '00000000-0000-4000-8000-000000000022';
const flowId = '00000000-0000-4000-8000-000000000011';
const visitId = 'c3'.repeat(32);
const credential = 'a1'.repeat(32);
const attemptId = 'b2'.repeat(32);
const destination = '/listings/alpha';
const startedAt = 1_000_000;
const expiresAt = 1_060_000;

function seedPreparedReturn(entry: 'login' | 'register' = 'login') {
  const scope = {
    kind: 'listing' as const,
    visitId,
    generation: '1',
    flowId,
    resourceId: listingId,
    destination,
  };
  const grant = {
    status: 'active' as const,
    scope,
    credential,
    accountId: null,
    sessionGeneration: '1',
    startedAt,
    expiresAt,
    minimumRevision: 0,
  };
  const key = new Uint8Array(32).fill(9);
  const opened = openCheckpoint({
    scope,
    storage: sessionStorage,
    now: () => startedAt + 100,
    authorization: () => grant,
  }, 'start', credential, key);
  if (opened.status !== 'ready') throw new Error('Failed to open fixture checkpoint');
  opened.checkpoint.accept({ type: 'edit-question', question: 'What is the schema coverage?' });
  opened.checkpoint.release();

  const discovery = {
    admission: {
      admissionId: '00000000-0000-4000-8000-000000000055',
      listingId,
      destination,
    },
    scope,
    startedAt,
    expiresAt,
  };
  sessionStorage.setItem(LISTING_TAB_FENCE, encodeListingDiscovery(discovery));

  const operation = {
    flowId,
    listingId,
    destination,
    requestId: '00000000-0000-4000-8000-000000000066',
    previousAttemptId: null,
    entry,
    revision: 1,
    selection: { kind: 'draft' as const, draftRevision: 1 },
  };
  const pendingRaw = saveListingReturnJournal(sessionStorage, discovery, null, {
    version: 1,
    scope,
    startedAt,
    expiresAt,
    operation,
    phase: 'pending',
  });
  if (!pendingRaw) throw new Error('Failed to save pending journal');
  const preparedRecord = {
    version: 1 as const,
    scope,
    startedAt,
    expiresAt,
    operation,
    phase: 'prepared' as const,
    receipt: { attemptId, expiresAt: expiresAt - 5_000 },
  };
  const preparedRaw = saveListingReturnJournal(sessionStorage, discovery, pendingRaw, preparedRecord);
  if (!preparedRaw) throw new Error('Failed to save prepared journal');
  return { scope, discovery, preparedRecord };
}

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  history.replaceState(null, '', '/');
  vi.unstubAllEnvs();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('listing-password-auth flags, deployment and revocation', () => {
  it('defaults both flags to OFF and requires exact literal "true" plus HTTPS origins', () => {
    expect(isListingContinuityEnabled()).toBe(false);
    expect(isListingPasswordReturnEnabled()).toBe(false);
    for (const value of ['false', '1', 'TRUE', 'yes', '']) {
      vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', value);
      vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', value);
      expect(isListingContinuityEnabled()).toBe(false);
      expect(isListingPasswordReturnEnabled()).toBe(false);
    }
    vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'false');
    vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'true');
    expect(isListingPasswordReturnEnabled()).toBe(false);

    vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'false');
    vi.stubEnv('NEXT_PUBLIC_LISTING_CONTINUITY_ENABLED', 'true');
    expect(isListingContinuityEnabled()).toBe(true);
    expect(isListingPasswordReturnEnabled()).toBe(false);
    vi.stubEnv('NEXT_PUBLIC_LISTING_PASSWORD_RETURN_ENABLED', 'true');
    expect(isListingPasswordReturnEnabled()).toBe(true);

    expect(readListingContinuityDeployment()).toBeUndefined();
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://market.example.test');
    vi.stubEnv('NEXT_PUBLIC_API_URL', apiOrigin);
    expect(readListingContinuityDeployment()).toBeUndefined();
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', marketOrigin + '/');
    expect(readListingContinuityDeployment()).toBeUndefined();
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', marketOrigin);
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://localhost:8000');
    expect(readListingContinuityDeployment()).toBeUndefined();
    vi.stubEnv('NEXT_PUBLIC_API_URL', apiOrigin);
    expect(readListingContinuityDeployment()).toMatchObject({
      marketplaceOrigin: marketOrigin,
      apiOrigin,
    });
  });

  it('matches only exact hashless listing auth redirects', () => {
    expect(exactListingAuthRedirect({ search: '?redirect=%2Flistings%2Falpha', hash: '' }, destination)).toBe(true);
    expect(exactListingAuthRedirect({ search: '?redirect=%2Flistings%2Fother', hash: '' }, destination)).toBe(false);
    expect(exactListingAuthRedirect({ search: '?redirect=%2Flistings%2Falpha&extra=1', hash: '' }, destination)).toBe(false);
    expect(exactListingAuthRedirect({ search: '?redirect=%2Flistings%2Falpha', hash: '#frag' }, destination)).toBe(false);
  });

  it('revokes tab continuity by clearing sealed envelope and return journal while recording tombstones', () => {
    const { scope } = seedPreparedReturn('register');
    expect(sessionStorage.getItem(`ai-market:continuity:${flowId}`)).toBeTruthy();
    expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBeTruthy();
    expect(isListingFlowRevoked(sessionStorage, scope)).toBe(false);

    revokeListingTabContinuity(sessionStorage);

    expect(isListingFlowRevoked(sessionStorage, scope)).toBe(true);
    expect(sessionStorage.getItem(`ai-market:continuity:${flowId}`)).toBeNull();
    expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBeNull();
    const ledger = sessionStorage.getItem(LISTING_REVOKED_FLOWS)!;
    expect(ledger).toBeTruthy();
    expect(ledger).not.toContain(credential);
    expect(localStorage.length).toBe(0);
  });
});
