import type { PrivateInquiryHistory } from '@/api/inquiry-private-history';
import { isRequestId } from '../buyer-request-publication';
import type { FlowScope } from './checkpoint';
import { isRevision, isSnapshot } from './state';

type ListingScope = Pick<Extract<FlowScope, { kind: 'listing' }>, 'kind' | 'resourceId' | 'flowId'>;
type HistoryExtent = Readonly<{ flow_id: string; revision: number; turn_count: number }>;

type ExpectedAssociation = Readonly<{
  listingId: ListingScope['resourceId'];
  accountId: string;
  extent: HistoryExtent;
}>;

type PrivateTurn = PrivateInquiryHistory[number]['turns'][number] & { ordinal: number };
type PrivateHistory = Pick<HistoryExtent, 'flow_id' | 'revision'> & { turns: PrivateTurn[] };

type Transfer =
  | { status: 'invalid' }
  | { status: 'empty' }
  | { status: 'ready'; history: PrivateHistory };

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && value.length === 36 && isRequestId(value);
}

function transferableText(value: string) {
  // A lone surrogate cannot round-trip as UTF-8. With /u, valid pairs match as whole code points.
  return !value.includes('\0') && !/[\uD800-\uDFFF]/u.test(value);
}

/** Project a frozen listing snapshot only for an explicit buyer-private association.
 * The caller supplies its actual checkpoint scope and an independently authorized
 * expectation. Matching here checks consistency. The writer still verifies authority. */
export function prepareListingHistoryTransfer(
  snapshot: unknown,
  scope: Readonly<ListingScope>,
  expected: ExpectedAssociation,
): Transfer {
  const extent = expected?.extent;
  if (!isSnapshot(snapshot, 'listing') || snapshot.kind !== 'listing'
    || scope?.kind !== 'listing' || !isUuid(expected?.listingId) || scope.resourceId !== expected.listingId
    || !isUuid(expected.accountId) || snapshot.accountId !== expected.accountId
    || !isUuid(extent?.flow_id) || scope.flowId !== extent.flow_id
    || !isRevision(extent.revision) || snapshot.revision !== extent.revision
    || !isRevision(extent.turn_count) || snapshot.turns.length !== extent.turn_count) {
    return { status: 'invalid' };
  }
  if (extent.turn_count === 0) return { status: 'empty' };

  const turns: PrivateTurn[] = [];
  for (const turn of snapshot.turns) {
    // isSnapshot validates order and shape. Iteration also detects sparse slots.
    if (!turn || !transferableText(turn.question)) return { status: 'invalid' };
    const { ordinal, question, result } = turn;
    if (result.kind === 'pending') return { status: 'invalid' };
    if (result.kind === 'answered') {
      if (!transferableText(result.answer)) return { status: 'invalid' };
      turns.push({ ordinal: ordinal - 1, question, outcome: 'answer', answer: result.answer });
    } else {
      if ('answer' in result) return { status: 'invalid' };
      // The pinned backend has no separate outcome for a client-side length refusal.
      const outcome = result.kind === 'fallback'
        ? result.outcome === 'message_too_long' ? 'failed' : result.outcome
        : result.kind;
      turns.push({ ordinal: ordinal - 1, question, outcome, answer: null });
    }
  }
  return { status: 'ready', history: { flow_id: extent.flow_id, revision: extent.revision, turns } };
}
