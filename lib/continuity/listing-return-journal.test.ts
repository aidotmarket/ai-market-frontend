// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListingReadbackFence } from './listing-admission-http';
import {
  LISTING_RETURN_JOURNAL, loadListingReturnJournal, readListingReturnJournal, retireListingReturnJournal, saveListingReturnJournal,
  type ListingReturnJournal,
} from './listing-return-journal';

const fence: ListingReadbackFence = {
  scope: {
    kind: 'listing',
    visitId: 'b'.repeat(64),
    generation: '1',
    flowId: '00000000-0000-4000-8000-000000000001',
    resourceId: '00000000-0000-4000-8000-000000000002',
    destination: '/listings/synthetic-listing',
  },
  startedAt: 1_000_000,
  expiresAt: 1_060_000,
};
const pending = {
  version: 1, phase: 'pending', ...fence,
  operation: {
    flowId: fence.scope.flowId, listingId: fence.scope.resourceId, destination: fence.scope.destination,
    requestId: '00000000-0000-4000-8000-000000000003', previousAttemptId: null,
    entry: 'register', revision: 99_999_999_999_999, selection: { kind: 'draft', draftRevision: 7 },
  },
} satisfies ListingReturnJournal;
const receipt = { attemptId: 'd'.repeat(64), expiresAt: 1_030_000 };
const prepared = { ...pending, phase: 'prepared', receipt } satisfies ListingReturnJournal;
const canceled = { ...pending, phase: 'canceled', prepared: false, receipt } satisfies ListingReturnJournal;

beforeEach(() => sessionStorage.clear());

describe('listing return operation journal', () => {
  it('persists exact metadata for replay across reads and acknowledges prepared and canceled phases', () => {
    expect(loadListingReturnJournal(sessionStorage, fence)).toEqual({ status: 'missing' });
    const pendingRaw = saveListingReturnJournal(sessionStorage, fence, null, pending);
    expect(pendingRaw).toBe(JSON.stringify(pending));
    const stored = loadListingReturnJournal(sessionStorage, fence);
    expect(stored).toEqual({ status: 'found', raw: pendingRaw, record: pending });
    if (stored.status !== 'found') throw new Error('Pending journal was not saved');
    expect(stored.record.operation).toEqual(pending.operation);
    const preparedRaw = saveListingReturnJournal(sessionStorage, fence, stored.raw, prepared);
    expect(preparedRaw).toBe(JSON.stringify(prepared));
    const acknowledged = { ...canceled, prepared: true };
    const canceledRaw = saveListingReturnJournal(sessionStorage, fence, preparedRaw!, acknowledged);
    expect(loadListingReturnJournal(sessionStorage, fence))
      .toEqual({ status: 'found', raw: canceledRaw, record: acknowledged });
    expect(sessionStorage.length).toBe(1);
  });

  it('preserves the operation when cancellation won before preparation', () => {
    const raw = saveListingReturnJournal(sessionStorage, fence, null, pending);
    expect(raw).toBeDefined();
    expect(saveListingReturnJournal(sessionStorage, fence, raw!, canceled)).toBe(JSON.stringify(canceled));
    expect(loadListingReturnJournal(sessionStorage, fence))
      .toEqual({ status: 'found', raw: JSON.stringify(canceled), record: canceled });
  });

  it.each([
    'null', '[1]', '{', '{}', ' '.repeat(8193),
    JSON.stringify({ ...pending, version: 2 }),
    JSON.stringify({ ...pending, phase: 'unknown' }),
    JSON.stringify({ ...pending, extra: true }),
    JSON.stringify({ ...pending, receipt }),
    JSON.stringify({ ...pending, startedAt: fence.startedAt + 1 }),
    JSON.stringify({ ...pending, expiresAt: fence.expiresAt + 1 }),
    JSON.stringify({ ...pending, expiresAt: fence.startedAt }),
    JSON.stringify({ ...pending, scope: { ...fence.scope, visitId: 'f'.repeat(64) } }),
    JSON.stringify({ ...pending, scope: { ...fence.scope, generation: '2' } }),
    JSON.stringify({ ...pending, scope: { ...fence.scope, destination: '/listings/other' } }),
    JSON.stringify({ ...pending, scope: { ...fence.scope, kind: 'respond' } }),
    JSON.stringify({ ...pending, operation: { ...pending.operation, destination: '/listings/other' } }),
    JSON.stringify({ ...pending, operation: { ...pending.operation, revision: 6 } }),
    JSON.stringify({ ...prepared, receipt: { ...receipt, expiresAt: fence.expiresAt + 1 } }),
    JSON.stringify({ ...prepared, receipt: { ...receipt, attemptId: pending.operation.previousAttemptId } }),
    JSON.stringify({ ...canceled, prepared: 'false' }),
    JSON.stringify({ ...canceled, prepared: undefined, extra: true }),
  ])('keeps malformed, foreign, or out-of-bounds journal %# unavailable', raw => {
    sessionStorage.setItem(LISTING_RETURN_JOURNAL, raw);
    expect(readListingReturnJournal(raw, fence)).toBeUndefined();
    expect(loadListingReturnJournal(sessionStorage, fence)).toEqual({ status: 'unavailable' });
    expect(saveListingReturnJournal(sessionStorage, fence, raw, pending)).toBeUndefined();
    expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBe(raw);
  });

  it('refuses to serialize unexpected content, credentials, or key material at any journal level', () => {
    const tainted = [
      { ...pending, credential: 'synthetic-grant' },
      { ...pending, scope: { ...fence.scope, key: 'synthetic-key' } },
      { ...pending, operation: { ...pending.operation, question: 'synthetic question' } },
      { ...pending, operation: { ...pending.operation,
        selection: { ...pending.operation.selection, text: 'synthetic text' } } },
      { ...prepared, receipt: { ...receipt, credential: 'synthetic-grant' } },
    ];
    const setItem = vi.fn();
    const storage = { getItem: () => null, setItem };
    for (const record of tainted) {
      expect(saveListingReturnJournal(storage, fence, null, record)).toBeUndefined();
      expect(readListingReturnJournal(JSON.stringify(record), fence)).toBeUndefined();
    }
    expect(setItem).not.toHaveBeenCalled();
  });

  it('fails closed when storage throws or cannot confirm the write', () => {
    const blocked = () => { throw new DOMException('synthetic denial', 'SecurityError'); };
    const setItem = vi.fn();
    const inaccessible = { getItem: blocked, setItem };
    expect(loadListingReturnJournal(inaccessible, fence)).toEqual({ status: 'unavailable' });
    expect(saveListingReturnJournal(inaccessible, fence, null, pending)).toBeUndefined();
    expect(setItem).not.toHaveBeenCalled();
    expect(saveListingReturnJournal({ getItem: () => null, setItem: blocked }, fence, null, pending)).toBeUndefined();
    expect(saveListingReturnJournal({ getItem: () => null, setItem }, fence, null, pending)).toBeUndefined();
    expect(setItem).toHaveBeenCalledOnce();
  });

  it('rejects phase skips, operation changes, forged acknowledgement, and a broken predecessor chain', () => {
    expect(saveListingReturnJournal(sessionStorage, fence, null, prepared)).toBeUndefined();
    const raw = saveListingReturnJournal(sessionStorage, fence, null, pending)!;
    expect(saveListingReturnJournal(sessionStorage, fence, raw, { ...canceled, prepared: true })).toBeUndefined();
    expect(saveListingReturnJournal(sessionStorage, fence, raw, {
      ...prepared, operation: { ...pending.operation, selection: { kind: 'draft', draftRevision: 8 } },
    })).toBeUndefined();
    const preparedRaw = saveListingReturnJournal(sessionStorage, fence, raw, prepared)!;
    expect(saveListingReturnJournal(sessionStorage, fence, preparedRaw, canceled)).toBeUndefined();
    expect(saveListingReturnJournal(sessionStorage, fence, preparedRaw, {
      ...canceled, prepared: true, receipt: { ...receipt, attemptId: 'f'.repeat(64) },
    })).toBeUndefined();
    const canceledRaw = saveListingReturnJournal(sessionStorage, fence, preparedRaw, { ...canceled, prepared: true })!;
    const next = { ...pending, operation: { ...pending.operation, requestId: '00000000-0000-4000-8000-000000000004' } };
    expect(saveListingReturnJournal(sessionStorage, fence, canceledRaw, next)).toBeUndefined();
    const shorter = { ...fence, expiresAt: fence.expiresAt - 10_000 };
    const chained = { ...next, expiresAt: shorter.expiresAt, operation: { ...next.operation, previousAttemptId: receipt.attemptId } };
    expect(saveListingReturnJournal(sessionStorage, shorter, canceledRaw, chained)).toBe(JSON.stringify(chained));
  });

  it('chains a new pending operation onto absent storage only from an exact validated cancellation', () => {
    const next = { ...pending, operation: { ...pending.operation, requestId: '00000000-0000-4000-8000-000000000004',
      previousAttemptId: receipt.attemptId } } satisfies ListingReturnJournal;
    const other = '00000000-0000-4000-8000-000000000005';
    // Ordinary first writes are unchanged. A chained operation needs its predecessor.
    expect(saveListingReturnJournal(sessionStorage, fence, null, next)).toBeUndefined();
    for (const [predecessor, record, expected] of [
      [pending, next, null], [prepared, next, null], [{ ...canceled, extra: true }, next, null],
      [{ ...canceled, startedAt: fence.startedAt + 1 }, next, null],
      [{ ...canceled, scope: { ...fence.scope, flowId: '00000000-0000-4000-8000-000000000009' } }, next, null],
      [canceled, { ...next, operation: { ...next.operation, previousAttemptId: 'f'.repeat(64) } }, null],
      [canceled, { ...next, operation: { ...next.operation, previousAttemptId: null } }, null],
      [canceled, { ...next, operation: { ...next.operation, requestId: pending.operation.requestId } }, null],
      [{ ...canceled, expiresAt: fence.expiresAt - 1, receipt: { ...receipt, expiresAt: fence.expiresAt - 1 } }, next, null],
      [canceled, { ...next, phase: 'prepared', receipt: { ...receipt, attemptId: 'e'.repeat(64) } }, null],
      [canceled, { ...next, phase: 'canceled', prepared: false, receipt: { ...receipt, attemptId: 'e'.repeat(64) } }, null],
      // The predecessor applies only while storage is confirmed absent.
      [canceled, next, JSON.stringify(canceled)],
      [canceled, next, JSON.stringify({ ...pending, operation: { ...pending.operation, requestId: other } })],
    ] as Array<[ListingReturnJournal, ListingReturnJournal, string | null]>) {
      sessionStorage.clear();
      if (expected !== null) sessionStorage.setItem(LISTING_RETURN_JOURNAL, expected);
      expect(saveListingReturnJournal(sessionStorage, fence, expected, record, undefined, predecessor)).toBeUndefined();
      expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBe(expected);
    }
    sessionStorage.clear();
    const stale = { getItem: () => JSON.stringify(canceled), setItem: vi.fn() };
    expect(saveListingReturnJournal(stale, fence, null, next, undefined, canceled)).toBeUndefined();
    expect(stale.setItem).not.toHaveBeenCalled();
    for (const predecessor of [canceled, { ...canceled, prepared: true }]) {
      sessionStorage.clear();
      const raw = saveListingReturnJournal(sessionStorage, fence, null, next, undefined, predecessor);
      expect(raw).toBe(JSON.stringify(next));
      // The canceled predecessor itself is never written back.
      expect(loadListingReturnJournal(sessionStorage, fence)).toEqual({ status: 'found', raw, record: next });
    }
  });

  it('retires only the exact validated record when removal is acknowledged', () => {
    const raw = saveListingReturnJournal(sessionStorage, fence, null, pending)!;
    const removeItem = vi.fn();
    expect(retireListingReturnJournal({ getItem: () => raw, removeItem }, fence, raw)).toBe(false);
    expect(removeItem).toHaveBeenCalledOnce();
    removeItem.mockClear();
    expect(retireListingReturnJournal({ getItem: () => 'foreign', removeItem }, fence, raw)).toBe(false);
    expect(removeItem).not.toHaveBeenCalled();
    expect(retireListingReturnJournal(sessionStorage, fence, raw)).toBe(true);
    expect(loadListingReturnJournal(sessionStorage, fence)).toEqual({ status: 'missing' });
  });

  it('leaves a replacement operation in storage when the expected journal is stale', () => {
    const raw = saveListingReturnJournal(sessionStorage, fence, null, pending);
    const replacement = JSON.stringify({ ...pending,
      operation: { ...pending.operation, requestId: '00000000-0000-4000-8000-000000000009' } });
    sessionStorage.setItem(LISTING_RETURN_JOURNAL, replacement);
    expect(saveListingReturnJournal(sessionStorage, fence, raw!, prepared)).toBeUndefined();
    expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBe(replacement);
  });
});
