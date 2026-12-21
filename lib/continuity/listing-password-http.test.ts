// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sessionCsrf } from '@/lib/session-csrf';
import type { ListingReadbackFence, ListingReturnOperation } from './listing-admission-http';
import {
  abandonListingCheckpointDelivery,
  abandonListingVisitBootstrap,
  advanceListingBoundCheckpoint,
  LISTING_CHECKPOINT_ABANDON_PATH,
  LISTING_RETURN_ADVANCE_PATH,
  LISTING_RETURN_HANDOFF_PATH,
  LISTING_RETURN_RECONCILE_PATH,
  LISTING_RETURN_RESOLVE_PATH,
  LISTING_RETURN_RESTORE_PATH,
  LISTING_VISIT_ABANDON_PATH,
  requestListingPasswordHandoff,
  requestListingPasswordRestore,
  resolveListingReturnNavigation,
  type ListingPasswordSelection,
} from './listing-password-http';

const apiOrigin = 'https://api.example.test';
const credential = 'a1'.repeat(32);
const attemptId = 'b2'.repeat(32);
const visitId = 'c3'.repeat(32);
const flowId = '00000000-0000-4000-8000-000000000011';
const listingId = '00000000-0000-4000-8000-000000000022';
const accountId = '00000000-0000-4000-8000-000000000033';
const destination = '/listings/alpha-dataset';
const accessToken = `${btoa('{"alg":"HS256"}')}.${btoa(JSON.stringify({ sub: accountId }))}.sig`;

const selection: ListingPasswordSelection = {
  flowId,
  listingId,
  destination,
  attemptId,
};

const fence: ListingReadbackFence = {
  scope: {
    kind: 'listing',
    visitId,
    generation: '1',
    flowId,
    resourceId: listingId,
    destination,
  },
  startedAt: 1_000_000,
  expiresAt: 1_060_000,
};

const operation: ListingReturnOperation = {
  flowId,
  listingId,
  destination,
  requestId: '00000000-0000-4000-8000-000000000044',
  previousAttemptId: null,
  entry: 'login',
  revision: 4,
  selection: { kind: 'draft', draftRevision: 2 },
};

function makeResponse(
  path: string,
  body: BodyInit | null,
  options: { status?: number; type?: string; cache?: string; redirected?: boolean; url?: string } = {},
) {
  const headers: Record<string, string> = {};
  if (options.cache !== '') headers['Cache-Control'] = options.cache ?? 'no-store';
  if (body !== null) headers['Content-Type'] = options.type ?? 'application/json';
  const res = new Response(body, {
    status: options.status ?? (body === null ? 204 : 200),
    headers,
  });
  Object.defineProperties(res, {
    url: { value: options.url ?? apiOrigin + path },
    redirected: { value: options.redirected ?? false },
  });
  return res;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('listing-password-http typed fail-closed adapters', () => {
  it('posts exact authenticated handoff and reconcile requests and validates completed receipts', async () => {
    const completed = {
      status: 'completed',
      attemptId,
      accountId,
      method: 'password-2fa',
      checkpointRevision: 4,
      attemptGeneration: 1,
      serverTime: 1_005_000,
      registrationReplacement: true,
    };
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(makeResponse(LISTING_RETURN_HANDOFF_PATH, JSON.stringify(completed)))
      .mockResolvedValueOnce(makeResponse(LISTING_RETURN_RECONCILE_PATH, JSON.stringify({ status: 'pending', serverTime: 1_006_000 })));

    const signal = new AbortController().signal;
    const first = await requestListingPasswordHandoff(fetcher, apiOrigin, 'handoff', selection, credential, accessToken, signal);
    expect(first).toEqual(completed);
    expect(fetcher).toHaveBeenNthCalledWith(1, apiOrigin + LISTING_RETURN_HANDOFF_PATH, {
      method: 'POST',
      mode: 'cors',
      credentials: 'include',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: expect.any(AbortSignal),
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
        'X-CSRF-Token': sessionCsrf(accessToken),
        'X-Listing-Flow-Grant': credential,
      },
      body: JSON.stringify(selection),
    });

    const second = await requestListingPasswordHandoff(fetcher, apiOrigin, 'reconcile', selection, credential, accessToken, signal);
    expect(second).toEqual({ status: 'pending', serverTime: 1_006_000 });
  });

  it.each([
    ['unmounted 404', makeResponse(LISTING_RETURN_HANDOFF_PATH, JSON.stringify({ detail: 'Not Found' }), { status: 404 })],
    ['denied 403', makeResponse(LISTING_RETURN_HANDOFF_PATH, JSON.stringify({ error: 'unavailable' }), { status: 403 })],
    ['missing no-store', makeResponse(LISTING_RETURN_HANDOFF_PATH, JSON.stringify({ status: 'pending' }), { cache: 'private' })],
    ['redirected', makeResponse(LISTING_RETURN_HANDOFF_PATH, JSON.stringify({ status: 'pending' }), { redirected: true })],
    ['wrong final URL', makeResponse(LISTING_RETURN_HANDOFF_PATH, JSON.stringify({ status: 'pending' }), { url: apiOrigin + '/other' })],
    ['mismatched attemptId', makeResponse(LISTING_RETURN_HANDOFF_PATH, JSON.stringify({
      status: 'completed', attemptId: 'f'.repeat(64), accountId, method: 'password',
      checkpointRevision: 4, attemptGeneration: 1, serverTime: 1_005_000,
    }))],
    ['unsupported method', makeResponse(LISTING_RETURN_HANDOFF_PATH, JSON.stringify({
      status: 'completed', attemptId, accountId, method: 'oauth',
      checkpointRevision: 4, attemptGeneration: 1, serverTime: 1_005_000,
    }))],
    ['extra fields', makeResponse(LISTING_RETURN_HANDOFF_PATH, JSON.stringify({
      status: 'completed', attemptId, accountId, method: 'password',
      checkpointRevision: 4, attemptGeneration: 1, serverTime: 1_005_000, extra: true,
    }))],
  ] as const)('fails closed on handoff %s', async (_case, res) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(res);
    await expect(
      requestListingPasswordHandoff(fetcher, apiOrigin, 'handoff', selection, credential, accessToken, new AbortController().signal),
    ).resolves.toEqual({ status: 'unavailable' });
  });

  it('validates account-bound restore grants and zeroes key material on invalid responses', async () => {
    const validAuthorization = {
      status: 'active',
      scope: fence.scope,
      credential,
      accountId,
      sessionGeneration: 'auth-gen-1',
      startedAt: fence.startedAt,
      expiresAt: fence.expiresAt - 1_000,
      minimumRevision: 4,
    };
    const keyBytes = Array.from({ length: 32 }, (_, i) => i + 1);
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(makeResponse(LISTING_RETURN_RESTORE_PATH, JSON.stringify({
        operation: 'restore',
        authorization: validAuthorization,
        serverTime: 1_005_000,
        key: keyBytes,
        readbackRevision: 6,
      })))
      .mockResolvedValueOnce(makeResponse(LISTING_RETURN_RESTORE_PATH, JSON.stringify({ detail: 'Not Found' }), { status: 404 }))
      .mockResolvedValueOnce(makeResponse(LISTING_RETURN_RESTORE_PATH, JSON.stringify({
        operation: 'restore',
        authorization: { ...validAuthorization, accountId: null },
        serverTime: 1_005_000,
        key: keyBytes,
      })))
      .mockResolvedValueOnce(makeResponse(LISTING_RETURN_RESTORE_PATH, JSON.stringify({
        operation: 'restore',
        authorization: { ...validAuthorization, minimumRevision: 3 },
        serverTime: 1_005_000,
        key: keyBytes,
      })))
      .mockResolvedValueOnce(makeResponse(LISTING_RETURN_RESTORE_PATH, JSON.stringify({
        operation: 'restore',
        authorization: { ...validAuthorization, expiresAt: fence.expiresAt + 1 },
        serverTime: 1_005_000,
        key: keyBytes,
      })));

    const signal = new AbortController().signal;
    const ok = await requestListingPasswordRestore(
      fetcher, apiOrigin, selection, fence, credential, accountId, 4, accessToken, signal,
    );
    expect(ok).toBeDefined();
    expect(ok?.grant.accountId).toBe(accountId);
    expect(ok?.readbackRevision).toBe(6);
    expect(Array.from(ok!.key)).toEqual(keyBytes);

    for (let i = 0; i < 4; i++) {
      await expect(
        requestListingPasswordRestore(fetcher, apiOrigin, selection, fence, credential, accountId, 4, accessToken, signal),
      ).resolves.toBeUndefined();
    }
  });

  it('fails closed without network calls on insecure origins or malformed selectors', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const signal = new AbortController().signal;
    await expect(abandonListingVisitBootstrap(fetcher, 'http://api.example.test')).resolves.toBe(false);
    await expect(abandonListingCheckpointDelivery(fetcher, apiOrigin, {
      admissionId: 'bad', listingId, destination,
    })).resolves.toBe(false);
    await expect(resolveListingReturnNavigation(fetcher, 'http://api.example.test', operation, fence, credential, signal))
      .resolves.toBeUndefined();
    await expect(requestListingPasswordHandoff(fetcher, apiOrigin, 'handoff', selection, 'bad', accessToken, signal))
      .resolves.toEqual({ status: 'unavailable' });
    await expect(requestListingPasswordRestore(fetcher, apiOrigin, selection, fence, credential, 'bad', 4, accessToken, signal))
      .resolves.toBeUndefined();
    await expect(advanceListingBoundCheckpoint(fetcher, apiOrigin, selection, credential, 5, 5, accessToken, signal))
      .resolves.toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('handles unmounted (404) and mounted responses across cleanup, navigation resolve and bound advance', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(makeResponse(LISTING_VISIT_ABANDON_PATH, null, { status: 404 }))
      .mockResolvedValueOnce(makeResponse(LISTING_VISIT_ABANDON_PATH, null, { status: 204 }))
      .mockResolvedValueOnce(makeResponse(LISTING_CHECKPOINT_ABANDON_PATH, null, { status: 204 }))
      .mockResolvedValueOnce(makeResponse(LISTING_RETURN_RESOLVE_PATH, JSON.stringify({ detail: 'Not Found' }), { status: 404 }))
      .mockResolvedValueOnce(makeResponse(LISTING_RETURN_RESOLVE_PATH, JSON.stringify({ status: 'never-sent' })))
      .mockResolvedValueOnce(makeResponse(LISTING_RETURN_ADVANCE_PATH, null, { status: 404 }))
      .mockResolvedValueOnce(makeResponse(LISTING_RETURN_ADVANCE_PATH, null, { status: 204 }));

    const signal = new AbortController().signal;
    await expect(abandonListingVisitBootstrap(fetcher, apiOrigin)).resolves.toBe(false);
    await expect(abandonListingVisitBootstrap(fetcher, apiOrigin)).resolves.toBe(true);
    await expect(abandonListingCheckpointDelivery(fetcher, apiOrigin, {
      admissionId: '00000000-0000-4000-8000-000000000099', listingId, destination,
    })).resolves.toBe(true);
    await expect(resolveListingReturnNavigation(fetcher, apiOrigin, operation, fence, credential, signal)).resolves.toBeUndefined();
    await expect(resolveListingReturnNavigation(fetcher, apiOrigin, operation, fence, credential, signal)).resolves.toBe('never-sent');
    await expect(advanceListingBoundCheckpoint(fetcher, apiOrigin, selection, credential, 4, 5, accessToken, signal)).resolves.toBe(false);
    await expect(advanceListingBoundCheckpoint(fetcher, apiOrigin, selection, credential, 4, 5, accessToken, signal)).resolves.toBe(true);
  });
});
