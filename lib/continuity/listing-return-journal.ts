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

function validJournal(record: unknown, fence: ListingReadbackFence): record is ListingReturnJournal {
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
    || candidate.expiresAt > fence.expiresAt) return false;
  if (candidate.phase === 'pending') return true;
  return (candidate.phase === 'prepared' || typeof candidate.prepared === 'boolean')
    && validListingReturnReceipt(candidate.receipt, candidate.operation, candidate.startedAt, candidate.expiresAt);
}

/** Storage identifies the operation to reconcile. It never grants access. */
export function readListingReturnJournal(raw: string, fence: ListingReadbackFence): ListingReturnJournal | undefined {
  if (raw.length > 8192) return;
  try {
    const record: unknown = JSON.parse(raw);
    if (validJournal(record, fence)) return record;
  } catch { /* An incomplete journal stays fenced. */ }
}

export function loadListingReturnJournal(storage: JournalStorage, fence: ListingReadbackFence): JournalRead {
  try {
    const raw = storage.getItem(LISTING_RETURN_JOURNAL);
    if (raw === null) return { status: 'missing' };
    const record = readListingReturnJournal(raw, fence);
    if (record) return { status: 'found', raw, record };
  } catch { /* Storage can be disabled or inaccessible. */ }
  return { status: 'unavailable' };
}

/** Return the acknowledged storage value for the caller's next update. */
export function saveListingReturnJournal(storage: JournalStorage, fence: ListingReadbackFence,
  expectedRaw: string | null, record: ListingReturnJournal): string | undefined {
  try {
    if (!validJournal(record, fence)) return;
    const raw = JSON.stringify(record);
    if (!readListingReturnJournal(raw, fence)) return;
    const current = storage.getItem(LISTING_RETURN_JOURNAL);
    if (current !== expectedRaw || (current !== null && !readListingReturnJournal(current, fence))) return;
    storage.setItem(LISTING_RETURN_JOURNAL, raw);
    if (storage.getItem(LISTING_RETURN_JOURNAL) === raw) return raw;
  } catch { /* Keep the operation unresolved if storage cannot acknowledge it. */ }
}
