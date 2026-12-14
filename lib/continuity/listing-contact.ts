import type { FlowScope } from './checkpoint';
import type { ListingDeliveryAttempt, ListingReceiptModel, ListingReceiptQuestion, ListingReceiptSelection } from './listing-receipts';
import type { Snapshot } from './state';

export type ListingContactSource = { kind: 'draft' } | { kind: 'turn'; ordinal: number };
export type ListingContactTarget = Readonly<{
  text: string;
  question: ListingReceiptQuestion;
  selection: ListingReceiptSelection;
}>;

export type ListingContactAuthChoice =
  | { kind: 'google' }
  | { kind: 'email-signup'; email: string }
  | { kind: 'sign-in' };

type Availability = 'ready' | 'pending' | 'unavailable' | 'interrupted' | 'disabled';
type ListingScope = Extract<FlowScope, { kind: 'listing' }>;

/** Supplied for one admitted listing and visitor. The provider owns pre-issuance
 * availability and auth intent. Once a command is reserved, all delivery
 * evidence comes from receipts. Replace the adapter when its authority changes. */
export type ListingContactAdapter = {
  scope: Readonly<ListingScope>;
  receipts: ListingReceiptModel;
  subscribe: (listener: () => void) => () => void;
  getVersion: () => number;
  readAvailability: (target: ListingContactTarget) => Availability;
} & (
  | {
    accountId: null;
    /** Arm only for this explicit choice. Abort disarms unissued intent. The
     * provider owns completion and must reserve on the authorized buyer model
     * before issuing, even if the UI is still showing an auth step. */
    startAuth: (choice: ListingContactAuthChoice, target: ListingContactTarget, signal: AbortSignal) => void;
  }
  | {
    accountId: string;
    nextCommandId: (target: ListingContactTarget) => string;
    /** Issue through mediation. Resolution alone says nothing about delivery. */
    send: (target: ListingContactTarget, attempt: ListingDeliveryAttempt) => Promise<void>;
  }
);

export function sameListingContactScope(a: ListingScope, b: ListingScope) {
  return a.visitId === b.visitId && a.generation === b.generation && a.flowId === b.flowId
    && a.resourceId === b.resourceId && a.destination === b.destination;
}

function draftIdentity(draftRevision: number): ListingReceiptQuestion {
  return { id: `draft:${draftRevision}`, draftRevision };
}

export function listingContactTarget(snapshot: Snapshot<'listing'>, source: ListingContactSource): ListingContactTarget {
  const ordinal = source.kind === 'turn' ? source.ordinal : snapshot.draft.recoveredFrom;
  const turn = ordinal === undefined ? undefined : snapshot.turns[ordinal - 1];
  if (!turn) {
    const question = draftIdentity(snapshot.draftRevision);
    return { text: snapshot.draft.question, question, selection: { kind: 'draft', question } };
  }

  const original = turn.origin && 'ordinal' in turn.origin ? snapshot.turns[turn.origin.ordinal - 1] : turn;
  const question = original.origin && 'draftRevision' in original.origin
    ? draftIdentity(original.origin.draftRevision)
    : { id: `turn:${original.ordinal}`, draftRevision: 0 };
  return { text: original.question, question, selection: { kind: 'turn', ordinal: original.ordinal } };
}
