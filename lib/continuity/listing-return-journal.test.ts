// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListingReadbackFence } from './listing-admission-http';
import {
  LISTING_RETURN_JOURNAL, loadListingReturnJournal, readListingReturnJournal, saveListingReturnJournal,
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
    requestId: '00000000-0000-4000-8000-000000000003', previousAttemptId: 'c'.repeat(64),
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

  it('leaves a replacement operation in storage when the expected journal is stale', () => {
    const raw = saveListingReturnJournal(sessionStorage, fence, null, pending);
    const replacement = JSON.stringify({ ...pending,
      operation: { ...pending.operation, requestId: '00000000-0000-4000-8000-000000000009' } });
    sessionStorage.setItem(LISTING_RETURN_JOURNAL, replacement);
    expect(saveListingReturnJournal(sessionStorage, fence, raw!, prepared)).toBeUndefined();
    expect(sessionStorage.getItem(LISTING_RETURN_JOURNAL)).toBe(replacement);
  });
});
