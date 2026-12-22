// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sessionCsrf } from '@/lib/session-csrf';
import type { ListingReadbackFence, ListingReturnOperation } from './listing-admission-http';
import {
  abandonListingCheckpointDelivery,
  abandonListingVisitBootstrap,
  advanceListingBoundCheckpoint,
  deliverListingCheckpointDocument,
  deliverListingCheckpointEdit,
  deliverListingCheckpointNavigation,
  LISTING_CHECKPOINT_ABANDON_PATH,
  LISTING_CHECKPOINT_DOCUMENT_PATH,
  LISTING_CHECKPOINT_EDIT_PATH,
  LISTING_CHECKPOINT_NAVIGATION_PATH,
  LISTING_FLOW_REVOKE_PATH,
  LISTING_RETURN_ADVANCE_PATH,
  LISTING_RETURN_HANDOFF_PATH,
  LISTING_RETURN_RECONCILE_PATH,
  LISTING_RETURN_RESOLVE_PATH,
  LISTING_RETURN_RESTORE_PATH,
  LISTING_RETURN_STREAM_PATH,
  LISTING_VISIT_ABANDON_PATH,
  requestListingPasswordHandoff,
  requestListingPasswordRestore,
  resolveListingReturnNavigation,
  revokeListingFlow,
  streamBoundListingQuestion,
  type ListingBoundGrant,
  type ListingPasswordSelection,
} from './listing-password-http';

const apiOrigin = 'https://api.example.test';
const credential = 'a1'.repeat(32);
const attemptId = 'b2'.repeat(32);
const visitId = 'c3'.repeat(32);
const flowId = '00000000-0000-4000-8000-000000000011';
const listingId = '00000000-0000-4000-8000-000000000022';
const accountId = '00000000-0000-4000-8000-000000000033';
const activationId = '00000000-0000-4000-8000-000000000055';
const event1Id = '00000000-0000-4000-8000-000000000066';
const event2Id = '00000000-0000-4000-8000-000000000077';
const turnId = '00000000-0000-4000-8000-000000000088';
const admissionId = '00000000-0000-4000-8000-000000000099';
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

const boundGrant: ListingBoundGrant = {
  status: 'active',
  scope: fence.scope,
  credential,
  accountId,
  sessionGeneration: 'auth-gen-1',
  startedAt: fence.startedAt,
  expiresAt: fence.expiresAt,
  minimumRevision: 4,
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

const baseFetchInit = {
  method: 'POST',
  mode: 'cors',
  credentials: 'include',
  redirect: 'error',
  cache: 'no-store',
  referrerPolicy: 'no-referrer',
  signal: expect.any(AbortSignal),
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

describe('listing-password-http offline request assertions across all nine mount paths and custody writer routes', () => {
  it('asserts exact offline method, headers and payloads for cleanup, revoke and resolve paths (paths 1–4)', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(makeResponse(LISTING_VISIT_ABANDON_PATH, null, { status: 204 }))
      .mockResolvedValueOnce(makeResponse(LISTING_CHECKPOINT_ABANDON_PATH, null, { status: 204 }))
      .mockResolvedValueOnce(makeResponse(LISTING_FLOW_REVOKE_PATH, null, { status: 204 }))
      .mockResolvedValueOnce(makeResponse(LISTING_RETURN_RESOLVE_PATH, JSON.stringify({ status: 'applied' })));
    const signal = new AbortController().signal;

    // 1. /listing-continuity/visit/abandon
    await expect(abandonListingVisitBootstrap(fetcher, apiOrigin)).resolves.toBe(true);
    expect(fetcher).toHaveBeenNthCalledWith(1, apiOrigin + LISTING_VISIT_ABANDON_PATH, baseFetchInit);

    // 2. /listing-continuity/checkpoint/abandon
    const abandonSelector = { admissionId, listingId, destination };
    await expect(abandonListingCheckpointDelivery(fetcher, apiOrigin, abandonSelector)).resolves.toBe(true);
    expect(fetcher).toHaveBeenNthCalledWith(2, apiOrigin + LISTING_CHECKPOINT_ABANDON_PATH, {
      ...baseFetchInit,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(abandonSelector),
    });

    // 3. /listing-continuity/revoke
    const flowSelector = { flowId, listingId, destination };
    await expect(revokeListingFlow(fetcher, apiOrigin, flowSelector, credential, signal)).resolves.toBe(true);
    expect(fetcher).toHaveBeenNthCalledWith(3, apiOrigin + LISTING_FLOW_REVOKE_PATH, {
      ...baseFetchInit,
      headers: {
        'Content-Type': 'application/json',
        'X-Listing-Flow-Grant': credential,
      },
      body: JSON.stringify(flowSelector),
    });

    // 4. /listing-continuity/return/resolve
    await expect(resolveListingReturnNavigation(fetcher, apiOrigin, operation, fence, credential, signal))
      .resolves.toBe('applied');
    expect(fetcher).toHaveBeenNthCalledWith(4, apiOrigin + LISTING_RETURN_RESOLVE_PATH, {
      ...baseFetchInit,
      headers: {
        'Content-Type': 'application/json',
        'X-Listing-Flow-Grant': credential,
      },
      body: JSON.stringify(operation),
    });
  });

  it('asserts exact offline requests and responses for handoff, reconcile, restore, owner-event advance and held bound stream (paths 5–9)', async () => {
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
    const advancePayload = {
      ...selection,
      eventId: event2Id,
      activationId,
      epoch: 1,
      previousEventId: event1Id,
      previousRevision: 4,
      nextRevision: 5,
    };
    const advanceReply = {
      status: 'applied',
      acceptedRevision: 5,
      epoch: 1,
      serverTime: 1_007_000,
    };

    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
      'X-CSRF-Token': sessionCsrf(accessToken),
      'X-Listing-Flow-Grant': credential,
    };

    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(makeResponse(LISTING_RETURN_HANDOFF_PATH, JSON.stringify(completed)))
      .mockResolvedValueOnce(makeResponse(LISTING_RETURN_RECONCILE_PATH, JSON.stringify({ status: 'pending', serverTime: 1_006_000 })))
      .mockResolvedValueOnce(makeResponse(LISTING_RETURN_RESTORE_PATH, JSON.stringify({
        operation: 'restore',
        authorization: validAuthorization,
        serverTime: 1_006_500,
        key: [...keyBytes],
        readbackRevision: 6,
      })))
      .mockResolvedValueOnce(makeResponse(LISTING_RETURN_ADVANCE_PATH, JSON.stringify(advanceReply)))
      .mockResolvedValueOnce(makeResponse(LISTING_RETURN_STREAM_PATH, JSON.stringify({ error: 'unavailable' }), { status: 403 }));

    const signal = new AbortController().signal;

    // 5. /listing-continuity/return/handoff
    await expect(requestListingPasswordHandoff(fetcher, apiOrigin, 'handoff', selection, credential, accessToken, signal))
      .resolves.toEqual(completed);
    expect(fetcher).toHaveBeenNthCalledWith(1, apiOrigin + LISTING_RETURN_HANDOFF_PATH, {
      ...baseFetchInit,
      headers: authHeaders,
      body: JSON.stringify(selection),
    });

    // 6. /listing-continuity/return/reconcile
    await expect(requestListingPasswordHandoff(fetcher, apiOrigin, 'reconcile', selection, credential, accessToken, signal))
      .resolves.toEqual({ status: 'pending', serverTime: 1_006_000 });
    expect(fetcher).toHaveBeenNthCalledWith(2, apiOrigin + LISTING_RETURN_RECONCILE_PATH, {
      ...baseFetchInit,
      headers: authHeaders,
      body: JSON.stringify(selection),
    });

    // 7. /listing-continuity/return/restore
    const restored = await requestListingPasswordRestore(
      fetcher, apiOrigin, selection, fence, credential, accountId, 4, accessToken, signal,
    );
    expect(restored?.grant.accountId).toBe(accountId);
    expect(restored?.readbackRevision).toBe(6);
    expect(Array.from(restored!.key)).toEqual(keyBytes);
    expect(fetcher).toHaveBeenNthCalledWith(3, apiOrigin + LISTING_RETURN_RESTORE_PATH, {
      ...baseFetchInit,
      headers: authHeaders,
      body: JSON.stringify(selection),
    });

    // 8. /listing-continuity/return/advance (full 10-field owner-event shape + JSON acceptedRevision response)
    await expect(advanceListingBoundCheckpoint(fetcher, apiOrigin, advancePayload, credential, accessToken, signal))
      .resolves.toEqual(advanceReply);
    expect(fetcher).toHaveBeenNthCalledWith(4, apiOrigin + LISTING_RETURN_ADVANCE_PATH, {
      ...baseFetchInit,
      headers: authHeaders,
      body: JSON.stringify(advancePayload),
    });

    // 9. /listing-continuity/return/stream (held 403 case fails closed without touching anonymous stream)
    await expect(
      streamBoundListingQuestion(
        fetcher,
        apiOrigin,
        { listingId, destination },
        boundGrant,
        'Post-handoff bound question?',
        'en',
        accessToken,
        signal,
        () => turnId,
      ),
    ).resolves.toEqual({ interrupted: true });
    expect(fetcher).toHaveBeenNthCalledWith(5, apiOrigin + LISTING_RETURN_STREAM_PATH, {
      ...baseFetchInit,
      headers: {
        ...authHeaders,
        'Idempotency-Key': turnId,
      },
      body: JSON.stringify({
        flowId,
        listingId,
        destination,
        question: 'Post-handoff bound question?',
        locale: 'en',
      }),
    });
    expect(fetcher).toHaveBeenCalledTimes(5);
  });

  it('accepts an optional canonical readbackAcceptedEventId on /return/restore and rejects malformed or extra fields', async () => {
    const authorization = {
      status: 'active', scope: fence.scope, credential, accountId, sessionGeneration: 'auth-gen-1',
      startedAt: fence.startedAt, expiresAt: fence.expiresAt - 1_000, minimumRevision: 4,
    };
    const restoreWith = async (extra: Record<string, unknown>) => {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(makeResponse(LISTING_RETURN_RESTORE_PATH, JSON.stringify({
        operation: 'restore', authorization, serverTime: 1_006_500, key: Array(32).fill(7), ...extra,
      })));
      return await requestListingPasswordRestore(
        fetcher, apiOrigin, selection, fence, credential, accountId, 4, accessToken, new AbortController().signal,
      );
    };
    // Absent: unchanged behaviour.
    const absent = await restoreWith({});
    expect(absent).toBeDefined();
    expect(absent && 'readbackAcceptedEventId' in absent).toBe(false);
    // Present with and without readbackRevision.
    expect((await restoreWith({ readbackAcceptedEventId: event1Id }))?.readbackAcceptedEventId).toBe(event1Id);
    expect(await restoreWith({ readbackRevision: 6, readbackAcceptedEventId: event2Id }))
      .toMatchObject({ readbackRevision: 6, readbackAcceptedEventId: event2Id });
    // Malformed values are refused, never ignored.
    for (const bad of [null, '', 'not-a-uuid', 'ABCDEF00-0000-4000-8000-000000000066',`${event1Id} `, 7, {}, [event1Id]]) {
      await expect(restoreWith({ readbackAcceptedEventId: bad })).resolves.toBeUndefined();
    }
    // Any other unknown field is still refused.
    await expect(restoreWith({ readbackAcceptedEventId: event1Id, acceptedEventId: event1Id })).resolves.toBeUndefined();
  });

  it('asserts exact offline requests and responses for /checkpoint/document, /checkpoint/edit and /checkpoint/navigation', async () => {
    const docInput = {
      flowId,
      listingId,
      destination,
      epoch: 0,
      activationId,
      acceptedRevision: 0,
      acceptedEventId: null,
    };
    const editInput = {
      flowId,
      listingId,
      destination,
      eventId: event1Id,
      activationId,
      epoch: 1,
      previousEventId: null,
      previousRevision: 0,
      nextRevision: 4,
    };
    const navInput = {
      ...operation,
      activationId,
      epoch: 1,
      acceptedEventId: event1Id,
    };

    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(makeResponse(LISTING_CHECKPOINT_DOCUMENT_PATH, JSON.stringify({
        status: 'applied',
        epoch: 1,
        serverTime: 1_001_000,
      })))
      .mockResolvedValueOnce(makeResponse(LISTING_CHECKPOINT_DOCUMENT_PATH, JSON.stringify({
        status: 'applied',
        epoch: 2,
        serverTime: 1_001_500,
      })))
      .mockResolvedValueOnce(makeResponse(LISTING_CHECKPOINT_EDIT_PATH, JSON.stringify({
        status: 'applied',
        acceptedRevision: 4,
        epoch: 1,
        serverTime: 1_002_000,
      })))
      .mockResolvedValueOnce(makeResponse(LISTING_CHECKPOINT_NAVIGATION_PATH, JSON.stringify({
        status: 'applied',
        attemptId,
        acceptedRevision: 4,
        epoch: 1,
        serverTime: 1_003_000,
      })));

    const signal = new AbortController().signal;

    // Anonymous /checkpoint/document (no Authorization header)
    await expect(deliverListingCheckpointDocument(fetcher, apiOrigin, docInput, credential, signal))
      .resolves.toEqual({ status: 'applied', epoch: 1, serverTime: 1_001_000 });
    expect(fetcher).toHaveBeenNthCalledWith(1, apiOrigin + LISTING_CHECKPOINT_DOCUMENT_PATH, {
      ...baseFetchInit,
      headers: {
        'Content-Type': 'application/json',
        'X-Listing-Flow-Grant': credential,
      },
      body: JSON.stringify(docInput),
    });

    // Post-handoff /checkpoint/document (with Authorization + X-CSRF-Token)
    const boundDocInput = { ...docInput, epoch: 1, recover: true };
    await expect(deliverListingCheckpointDocument(fetcher, apiOrigin, boundDocInput, credential, signal, accessToken))
      .resolves.toEqual({ status: 'applied', epoch: 2, serverTime: 1_001_500 });
    expect(fetcher).toHaveBeenNthCalledWith(2, apiOrigin + LISTING_CHECKPOINT_DOCUMENT_PATH, {
      ...baseFetchInit,
      headers: {
        'Content-Type': 'application/json',
        'X-Listing-Flow-Grant': credential,
        Authorization: `Bearer ${accessToken}`,
        'X-CSRF-Token': sessionCsrf(accessToken),
      },
      body: JSON.stringify(boundDocInput),
    });

    // Anonymous /checkpoint/edit
    await expect(deliverListingCheckpointEdit(fetcher, apiOrigin, editInput, credential, signal))
      .resolves.toEqual({ status: 'applied', acceptedRevision: 4, epoch: 1, serverTime: 1_002_000 });
    expect(fetcher).toHaveBeenNthCalledWith(3, apiOrigin + LISTING_CHECKPOINT_EDIT_PATH, {
      ...baseFetchInit,
      headers: {
        'Content-Type': 'application/json',
        'X-Listing-Flow-Grant': credential,
      },
      body: JSON.stringify(editInput),
    });

    // Independent /checkpoint/navigation
    await expect(deliverListingCheckpointNavigation(fetcher, apiOrigin, navInput, fence, credential, signal))
      .resolves.toEqual({
        status: 'applied',
        attemptId,
        acceptedRevision: 4,
        epoch: 1,
        serverTime: 1_003_000,
      });
    expect(fetcher).toHaveBeenNthCalledWith(4, apiOrigin + LISTING_CHECKPOINT_NAVIGATION_PATH, {
      ...baseFetchInit,
      headers: {
        'Content-Type': 'application/json',
        'X-Listing-Flow-Grant': credential,
      },
      body: JSON.stringify(navInput),
    });
  });

  it('sends the accepted-edit proof on every acquisition and validates the exact stale/pending writer projection', async () => {
    const signal = new AbortController().signal;
    const base = { flowId, listingId, destination, epoch: 3, activationId };
    const docResponse = (payload: object) => makeResponse(LISTING_CHECKPOINT_DOCUMENT_PATH, JSON.stringify(payload));
    const projection = { currentEpoch: 4, acceptedRevision: 7, acceptedEventId: event2Id, serverTime: 1_004_000 };

    // A non-recover request must carry both proof fields; a partial or malformed pair fails closed with zero I/O.
    const refused = vi.fn<typeof fetch>();
    for (const input of [
      base,
      { ...base, acceptedRevision: 7 },
      { ...base, acceptedEventId: event1Id },
      { ...base, acceptedRevision: 0, acceptedEventId: event1Id },
      { ...base, acceptedRevision: 7, acceptedEventId: null },
      { ...base, acceptedRevision: -1, acceptedEventId: null },
      { ...base, acceptedRevision: 1.5, acceptedEventId: event1Id },
      { ...base, acceptedRevision: 7, acceptedEventId: 'not-a-uuid' },
      { ...base, acceptedRevision: 7, acceptedEventId: '00000000-0000-4000-8000-0000000000AA' },
      { ...base, acceptedRevision: 7, acceptedEventId: undefined },
      { ...base, acceptedRevision: 7, recover: true },
      { ...base, acceptedRevision: 7, acceptedEventId: event1Id, extra: 1 },
    ]) {
      await expect(deliverListingCheckpointDocument(refused, apiOrigin, input as never, credential, signal))
        .resolves.toEqual({ status: 'unavailable' });
    }
    expect(refused).not.toHaveBeenCalled();

    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(docResponse({ status: 'stale', ...projection }))
      .mockResolvedValueOnce(docResponse({ status: 'pending', currentEpoch: 3, acceptedRevision: 0, acceptedEventId: null, serverTime: 1_004_500 }));
    const proofInput = { ...base, acceptedRevision: 6, acceptedEventId: event1Id };
    await expect(deliverListingCheckpointDocument(fetcher, apiOrigin, proofInput, credential, signal))
      .resolves.toEqual({ status: 'stale', ...projection });
    expect(fetcher).toHaveBeenNthCalledWith(1, apiOrigin + LISTING_CHECKPOINT_DOCUMENT_PATH, {
      ...baseFetchInit,
      headers: { 'Content-Type': 'application/json', 'X-Listing-Flow-Grant': credential },
      body: JSON.stringify({ ...base, acceptedRevision: 6, acceptedEventId: event1Id }),
    });
    // recover:true may omit the proof entirely.
    const recoverInput = { ...base, recover: true };
    await expect(deliverListingCheckpointDocument(fetcher, apiOrigin, recoverInput, credential, signal))
      .resolves.toEqual({ status: 'pending', currentEpoch: 3, acceptedRevision: 0, acceptedEventId: null, serverTime: 1_004_500 });
    expect(fetcher).toHaveBeenNthCalledWith(2, apiOrigin + LISTING_CHECKPOINT_DOCUMENT_PATH, {
      ...baseFetchInit,
      headers: { 'Content-Type': 'application/json', 'X-Listing-Flow-Grant': credential },
      body: JSON.stringify(recoverInput),
    });

    // Any other stale/pending shape is unavailable, including the pre-projection {status, serverTime} reply.
    for (const payload of [
      { status: 'stale', serverTime: 1_004_000 },
      { status: 'pending', serverTime: 1_004_000 },
      { status: 'stale', ...projection, extra: true },
      { status: 'stale', currentEpoch: 4, acceptedRevision: 7, serverTime: 1_004_000 },
      { status: 'stale', ...projection, acceptedEventId: null },
      { status: 'stale', ...projection, acceptedRevision: 0 },
      { status: 'pending', ...projection, acceptedRevision: 0, acceptedEventId: undefined },
      { status: 'stale', ...projection, acceptedEventId: 'nope' },
      { status: 'stale', ...projection, currentEpoch: -1 },
      { status: 'stale', ...projection, currentEpoch: 99_999_999_999_999 },
      { status: 'stale', ...projection, acceptedRevision: 100_000_000_000_000 },
      { status: 'stale', ...projection, serverTime: 0 },
      { status: 'stale', ...projection, currentEpoch: '4' },
      { status: 'applied', epoch: 4, serverTime: 1_004_000, acceptedRevision: 7 },
      { status: 'denied', ...projection },
    ]) {
      const one = vi.fn<typeof fetch>().mockResolvedValueOnce(docResponse(payload));
      await expect(deliverListingCheckpointDocument(one, apiOrigin, proofInput, credential, signal))
        .resolves.toEqual({ status: 'unavailable' });
    }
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

  it('rejects empty 204, mismatched acceptedRevision and malformed inputs on /return/advance and /checkpoint/edit', async () => {
    const advancePayload = {
      ...selection,
      eventId: event2Id,
      activationId,
      epoch: 1,
      previousEventId: event1Id,
      previousRevision: 4,
      nextRevision: 5,
    };
    const fetcher = vi.fn<typeof fetch>()
      // Empty 204 must NOT be treated as applied
      .mockResolvedValueOnce(makeResponse(LISTING_RETURN_ADVANCE_PATH, null, { status: 204 }))
      // Mismatched acceptedRevision fails closed
      .mockResolvedValueOnce(makeResponse(LISTING_RETURN_ADVANCE_PATH, JSON.stringify({
        status: 'applied', acceptedRevision: 6, epoch: 1, serverTime: 1_005_000,
      })))
      // Denied 403 fails closed
      .mockResolvedValueOnce(makeResponse(LISTING_RETURN_ADVANCE_PATH, JSON.stringify({ error: 'unavailable' }), { status: 403 }))
      // Stale status surfaces cleanly without acceptedRevision
      .mockResolvedValueOnce(makeResponse(LISTING_RETURN_ADVANCE_PATH, JSON.stringify({
        status: 'stale', serverTime: 1_005_000,
      })));

    const signal = new AbortController().signal;
    await expect(advanceListingBoundCheckpoint(fetcher, apiOrigin, advancePayload, credential, accessToken, signal))
      .resolves.toEqual({ status: 'unavailable' });
    await expect(advanceListingBoundCheckpoint(fetcher, apiOrigin, advancePayload, credential, accessToken, signal))
      .resolves.toEqual({ status: 'unavailable' });
    await expect(advanceListingBoundCheckpoint(fetcher, apiOrigin, advancePayload, credential, accessToken, signal))
      .resolves.toEqual({ status: 'unavailable' });
    await expect(advanceListingBoundCheckpoint(fetcher, apiOrigin, advancePayload, credential, accessToken, signal))
      .resolves.toEqual({ status: 'stale', serverTime: 1_005_000 });
    expect(fetcher).toHaveBeenCalledTimes(4);

    // Pre-flight validation rejects malformed or out-of-invariant inputs before any fetch call
    fetcher.mockClear();
    await expect(deliverListingCheckpointEdit(fetcher, apiOrigin, {
      flowId, listingId, destination, eventId: event1Id, activationId, epoch: 1,
      previousEventId: event2Id, // Must be null when previousRevision === 0!
      previousRevision: 0, nextRevision: 1,
    }, credential, signal)).resolves.toEqual({ status: 'unavailable' });
    await expect(deliverListingCheckpointEdit(fetcher, apiOrigin, {
      flowId, listingId, destination, eventId: event1Id, activationId, epoch: 1,
      previousEventId: null, // Must be UUID when previousRevision > 0!
      previousRevision: 1, nextRevision: 2,
    }, credential, signal)).resolves.toEqual({ status: 'unavailable' });
    await expect(advanceListingBoundCheckpoint(fetcher, apiOrigin, {
      ...advancePayload, previousRevision: 5, nextRevision: 5,
    }, credential, accessToken, signal)).resolves.toEqual({ status: 'unavailable' });
    await expect(revokeListingFlow(fetcher, 'http://api.example.test', { flowId, listingId, destination }, credential, signal))
      .resolves.toBe(false);
    await expect(streamBoundListingQuestion(
      fetcher, apiOrigin, { listingId, destination }, boundGrant, 'x'.repeat(4001), 'en', accessToken, signal, () => turnId,
    )).resolves.toEqual({ outcome: 'message_too_long' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('handles bound stream SSE 200 and 429 rate-limit responses when enabled on BE', async () => {
    const sseBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('event: done\ndata: {"outcome":"answer"}\n\n'));
        controller.close();
      },
    });
    const sseRes = new Response(sseBody, {
      status: 200,
      headers: {
        'Cache-Control': 'no-store',
        'Content-Type': 'text/event-stream; charset=utf-8',
      },
    });
    Object.defineProperty(sseRes, 'url', { value: apiOrigin + LISTING_RETURN_STREAM_PATH });

    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(sseRes)
      .mockResolvedValueOnce(makeResponse(LISTING_RETURN_STREAM_PATH, JSON.stringify({ error: 'rate_limited' }), { status: 429 }));
    const signal = new AbortController().signal;

    const first = await streamBoundListingQuestion(
      fetcher, apiOrigin, { listingId, destination }, boundGrant, 'Valid bound question?', 'en', accessToken, signal, () => turnId,
    );
    expect('body' in first).toBe(true);

    const second = await streamBoundListingQuestion(
      fetcher, apiOrigin, { listingId, destination }, boundGrant, 'Valid bound question?', 'en', accessToken, signal, () => turnId,
    );
    expect(second).toEqual({ outcome: 'rate_limited' });
  });
});
