import { scopeMatches } from './checkpoint';
import {
  listingReturnMatchesFence, validListingReturnOperation, validListingReturnReceipt,
  type ListingReadbackFence, type ListingReturnOperation, type ListingReturnReceipt,
} from './listing-admission-http';

export const LISTING_RETURN_JOURNAL = 'ai-market:listing-return:v1';

type RecordScope = Readonly<ListingReadbackFence & { version: 1; operation: ListingReturnOperation }>;
export type ListingReturnJournal = RecordScope & Readonly<
  | { phase: 'pending' }
  | { phase: 'prepared'; receipt: ListingReturnReceipt }
  | { phase: 'canceled'; receipt: ListingReturnReceipt; prepared: boolean }
>;

const recordFields = ['version', 'scope', 'startedAt', 'expiresAt', 'operation', 'phase'];
const scopeFields = ['kind', 'visitId', 'generation', 'flowId', 'resourceId', 'destination'];
type JournalStorage = Pick<Storage, 'getItem' | 'setItem'>;
type JournalRead =
  | { status: 'missing' }
  | { status: 'unavailable' }
  | { status: 'found'; raw: string; record: ListingReturnJournal };

function exactFields(value: unknown, fields: string[]) {
  return typeof value === 'object' && value !== null && Object.keys(value).length === fields.length
    && fields.every(field => Object.prototype.propertyIsEnumerable.call(value, field));
}

function validJournal(record: unknown, fence: ListingReadbackFence, historical = false): record is ListingReturnJournal {
  if (typeof record !== 'object' || record === null || !('phase' in record)) return false;
  const { phase } = record;
  const fields = phase === 'pending' ? recordFields
    : phase === 'prepared' ? [...recordFields, 'receipt']
      : phase === 'canceled' ? [...recordFields, 'receipt', 'prepared'] : undefined;
  if (!fields || !exactFields(record, fields)) return false;
  const candidate = record as ListingReturnJournal;
  if (candidate.version !== 1 || !exactFields(candidate.scope, scopeFields)
    || !validListingReturnOperation(candidate.operation) || !listingReturnMatchesFence(candidate.operation, fence)
    || !scopeMatches(candidate.scope, fence.scope) || candidate.startedAt !== fence.startedAt
    || !Number.isSafeInteger(candidate.expiresAt) || candidate.expiresAt <= candidate.startedAt
    || !listingReturnMatchesFence(candidate.operation, candidate)
    || (!historical && candidate.expiresAt > fence.expiresAt)) return false;
  if (candidate.phase === 'pending') return true;
  return (candidate.phase === 'prepared' || typeof candidate.prepared === 'boolean')
    && validListingReturnReceipt(candidate.receipt, candidate.operation, candidate.startedAt, candidate.expiresAt);
}

/** Storage identifies the operation to reconcile. It never grants access. */
export function readListingReturnJournal(raw: string, fence: ListingReadbackFence, historical = false): ListingReturnJournal | undefined {
  if (raw.length > 8192) return;
  try {
    const record: unknown = JSON.parse(raw);
    if (validJournal(record, fence, historical)) return record;
  } catch { /* An incomplete journal stays fenced. */ }
}

export function loadListingReturnJournal(storage: JournalStorage, fence: ListingReadbackFence, historical = false): JournalRead {
  try {
    const raw = storage.getItem(LISTING_RETURN_JOURNAL);
    if (raw === null) return { status: 'missing' };
    const record = readListingReturnJournal(raw, fence, historical);
    if (record) return { status: 'found', raw, record };
  } catch { /* Storage can be disabled or inaccessible. */ }
  return { status: 'unavailable' };
}

function sameOperation(a: ListingReturnOperation, b: ListingReturnOperation) {
  return a.requestId === b.requestId && a.previousAttemptId === b.previousAttemptId && a.entry === b.entry
    && a.revision === b.revision && (a.selection.kind === 'draft'
      ? b.selection.kind === 'draft' && a.selection.draftRevision === b.selection.draftRevision
      : b.selection.kind === 'turn' && a.selection.ordinal === b.selection.ordinal);
}

function canAdvance(previous: ListingReturnJournal | undefined, next: ListingReturnJournal) {
  if (!previous) return next.phase === 'pending' && next.operation.previousAttemptId === null;
  if (previous.phase === 'canceled') {
    return next.phase === 'pending' && next.operation.requestId !== previous.operation.requestId
      && next.operation.previousAttemptId === previous.receipt.attemptId
      && next.expiresAt <= previous.expiresAt;
  }
  if (!sameOperation(previous.operation, next.operation) || next.expiresAt !== previous.expiresAt) return false;
  if (previous.phase === 'pending') return next.phase === 'prepared' || (next.phase === 'canceled' && !next.prepared);
  return next.phase === 'canceled' && next.prepared && next.receipt.attemptId === previous.receipt.attemptId
    && next.receipt.expiresAt <= previous.receipt.expiresAt;
}

/** Return the acknowledged storage value for the caller's next update. Historical bounds identify
 * an existing operation after readback shortens the live deadline. New operations use the live fence.
 * Expose the exact successor before the write so a caller can reconcile a lost acknowledgement.
 * `absentPredecessor` is a validated cancellation settled in memory after its journal disappeared. It applies only
 * while storage is confirmed absent, and only a new pending operation chained to its receipt can follow it. */
export function saveListingReturnJournal(storage: JournalStorage, fence: ListingReadbackFence,
  expectedRaw: string | null, record: ListingReturnJournal, beforeWrite?: (raw: string) => void,
  absentPredecessor?: ListingReturnJournal): string | undefined {
  try {
    const historical = record.phase === 'canceled';
    if (!validJournal(record, fence, historical)) return;
    const raw = JSON.stringify(record);
    if (!readListingReturnJournal(raw, fence, historical)) return;
    if (absentPredecessor && (expectedRaw !== null || absentPredecessor.phase !== 'canceled'
      || !readListingReturnJournal(JSON.stringify(absentPredecessor), fence, true))) return;
    const current = storage.getItem(LISTING_RETURN_JOURNAL);
    if (current !== expectedRaw) return;
    const previous = current === null ? absentPredecessor : readListingReturnJournal(current, fence, true);
    if ((current !== null && !previous) || !canAdvance(previous, record)) return;
    beforeWrite?.(raw);
    storage.setItem(LISTING_RETURN_JOURNAL, raw);
    if (storage.getItem(LISTING_RETURN_JOURNAL) === raw) return raw;
  } catch { /* Keep the operation unresolved if storage cannot acknowledge it. */ }
}

/** Called only after independently confirmed revocation or qualified expiry of the flow. */
export function retireListingReturnJournal(storage: Pick<Storage, 'getItem' | 'removeItem'>,
  fence: ListingReadbackFence, expectedRaw: string) {
  try {
    if (!readListingReturnJournal(expectedRaw, fence, true) || storage.getItem(LISTING_RETURN_JOURNAL) !== expectedRaw) return false;
    storage.removeItem(LISTING_RETURN_JOURNAL);
    return storage.getItem(LISTING_RETURN_JOURNAL) === null;
  } catch { return false; }
}
