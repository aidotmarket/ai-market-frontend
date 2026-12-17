import { scopeMatches } from './checkpoint';
import { validListingReturnOperation, validListingReturnReceipt,
  type ListingReadbackFence, type ListingReturnOperation, type ListingReturnReceipt } from './listing-admission-http';
import type { ListingScope } from './listing';

export const LISTING_RETURN_JOURNAL = 'ai-market:listing-return:v1';

type RecordScope = Readonly<{
  version: 1;
  scope: ListingScope;
  startedAt: number;
  expiresAt: number;
  operation: ListingReturnOperation;
}>;
export type ListingReturnJournal = RecordScope & (
  | { phase: 'pending'; receipt?: undefined }
  | { phase: 'prepared'; receipt: ListingReturnReceipt }
  | { phase: 'canceled'; receipt: ListingReturnReceipt; prepared: boolean }
);

/** Storage identifies the operation to reconcile. It never grants access. */
export function readListingReturnJournal(raw: string, fence: ListingReadbackFence): ListingReturnJournal | undefined {
  if (raw.length > 8192) return;
  try {
    const record = JSON.parse(raw) as ListingReturnJournal;
    if (record.version !== 1 || !scopeMatches(record.scope, fence.scope) || Object.keys(record.scope).length !== 6
      || record.startedAt !== fence.startedAt
      || !Number.isSafeInteger(record.expiresAt) || record.expiresAt <= record.startedAt
      || record.expiresAt - record.startedAt > 3_600_000 || !validListingReturnOperation(record.operation)
      || record.operation.flowId !== fence.scope.flowId || record.operation.listingId !== fence.scope.resourceId
      || record.operation.destination !== fence.scope.destination) return;
    const fields = Object.keys(record).length;
    if (record.phase === 'pending' && fields === 6 && record.receipt === undefined) return record;
    if (((record.phase === 'prepared' && fields === 7)
      || (record.phase === 'canceled' && fields === 8 && typeof record.prepared === 'boolean'))
      && validListingReturnReceipt(record.receipt, record.operation, record.startedAt, record.expiresAt)) return record;
  } catch { /* An incomplete journal stays fenced. */ }
}
