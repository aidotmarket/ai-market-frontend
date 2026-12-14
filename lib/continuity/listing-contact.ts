import type { FlowScope } from './checkpoint';
import type { ListingDeliveryAttempt, ListingReceiptModel, ListingReceiptQuestion, ListingReceiptScope, MatchedListingDraft } from './listing-receipts';
import type { Snapshot } from './state';

type ListingScope = Extract<FlowScope, { kind: 'listing' }>;
export type ListingContactTarget = Readonly<
  | { kind: 'draft'; draft: MatchedListingDraft }
  | { kind: 'turn'; ordinal: number; text: string }
>;

export type ListingContactAuthChoice =
  | { kind: 'google' }
  | { kind: 'email-signup'; email: string }
  | { kind: 'sign-in' };

type Availability = 'ready' | 'pending' | 'unavailable' | 'interrupted' | 'disabled';

/** Injected only for an admitted visitor. The provider owns auth and mediation.
 * The receipt model owns issuance reservations and delivery outcomes. Publish
 * the auth session and its matching admission in the same commit to preserve
 * the open panel through sign-in. */
export type ListingContactAdapter = {
  scope: ListingReceiptScope;
  receipts: ListingReceiptModel;
  subscribe: (listener: () => void) => () => void;
  getVersion: () => number;
  readAvailability: (target: ListingContactTarget) => Availability;
} & (
  | {
    accountId: null;
    /** Accept one explicit choice and report pending when armed. Abort disarms
     * outstanding intent. Complete validation and reserve on the authorized
     * buyer's receipt owner before publishing the signed-in adapter. Cleanup
     * after this validated handoff leaves that reservation in force. An anonymous
     * receipt scope uses the provider's opaque visitor identity for scope.accountId. */
    startAuth: (choice: ListingContactAuthChoice, target: ListingContactTarget, signal: AbortSignal) => void;
  }
  | {
    accountId: string;
    nextCommandId: (target: ListingContactTarget) => string;
    /** Issue through mediation. Publish confirmed outcomes through scoped receipt
     * readback. Promise resolution alone provides no delivery evidence. */
    send: (target: ListingContactTarget, attempt: ListingDeliveryAttempt) => Promise<void>;
  }
);

export function sameListingScope(a: ListingScope, b: ListingScope) {
  return a.kind === b.kind && a.resourceId === b.resourceId && a.destination === b.destination
    && a.visitId === b.visitId && a.generation === b.generation && a.flowId === b.flowId;
}

export function listingDraftQuestion(draftRevision: number): ListingReceiptQuestion {
  return { id: `draft:${draftRevision}`, draftRevision };
}

export function matchedListingDraft(snapshot: Snapshot<'listing'>, scope: ListingReceiptScope): MatchedListingDraft {
  return { scope, question: listingDraftQuestion(snapshot.draftRevision), text: snapshot.draft.question };
}
