'use client';

import { createContext } from 'react';
import type { FlowScope } from './checkpoint';
import { sameListingScope } from './listing-contact';

type ListingScope = Extract<FlowScope, { kind: 'listing' }>;
export type ListingReceiptScope = Readonly<ListingScope & {
  sellerId: string;
  accountId: string;
  sessionGeneration: string;
}>;

type ListingReceiptCheckpoint = Readonly<{
  scope: ListingScope;
  credential: string;
  owner: number;
  accountId: string | null;
  sessionGeneration: string;
}>;

/** The adapter supplies a stable ID for the exact question within its flow.
 * Keep this identity and original draft revision when adding a history turn. */
export type ListingReceiptQuestion = Readonly<{ id: string; draftRevision: number }>;
export type ListingTurnDraftRevisions = Readonly<{ minimum: number; maximum: number }>;
export type ListingReceiptSelection =
  | { kind: 'draft'; question: ListingReceiptQuestion }
  | { kind: 'retained'; question: ListingReceiptQuestion }
  | { kind: 'turn'; ordinal: number; draftRevisions?: ListingTurnDraftRevisions };

type RetainedDraft = Readonly<{ question: ListingReceiptQuestion; text: string }>;

/** The caller supplies the exact current checkpoint draft and its verified binding. */
export type MatchedListingDraft = RetainedDraft & Readonly<{ scope: ListingReceiptScope }>;

export type ListingDeliveryAttempt = Readonly<{
  question: ListingReceiptQuestion;
  number: number;
  commandId: string;
}>;

type DeliveryOutcome = 'pending' | 'unknown' | 'held' | 'failed' | 'delivered';

export type ListingDeliveryReceipt = Readonly<{
  attempt: ListingDeliveryAttempt;
  turnOrdinal?: number;
  outcome: DeliveryOutcome;
}>;

/** A ready result is a complete, current read for the authorized scope. Omission
 * never settles a known attempt. The adapter verifies authority and maps
 * delivered only from confirmed delivery to the seller thread. */
export type ListingReceiptReader = (scope: ListingReceiptScope) => Promise<
  | { status: 'ready'; scope: ListingReceiptScope; receipts: readonly ListingDeliveryReceipt[] }
  | { status: 'unavailable' }
>;

export interface ListingReceiptModel {
  subscribe(listener: () => void): () => void;
  getVersion(): number;
  read(selection: ListingReceiptSelection): { outcome: DeliveryOutcome | 'none'; canIssue: boolean };
  refresh(draft?: MatchedListingDraft): Promise<void>;
  retainedDrafts(currentDraftRevision: number): readonly RetainedDraft[];
  turnAssociation(ordinal: number, draftRevisions?: ListingTurnDraftRevisions): 'linked' | 'unlinked' | 'unresolved';
  matchesCheckpoint(checkpoint: ListingReceiptCheckpoint, adapterScope: ListingReceiptScope): boolean;
  /** Record the checkpoint only while its adapter and this owner are present together. */
  verifyCheckpoint(checkpoint: ListingReceiptCheckpoint, adapterScope: ListingReceiptScope): boolean;
  promote(
    question: ListingReceiptQuestion, turnOrdinal: number,
    checkpoint: ListingReceiptCheckpoint, adapterScope?: ListingReceiptScope,
  ): boolean;
  /** Call only on explicit, independently authorized issuance. Reserves once
   * in this owner. The caller supplies a fresh, server-compatible command ID. */
  reserve(selection: ListingReceiptSelection, commandId: string, draft?: MatchedListingDraft): ListingDeliveryAttempt | null;
  markUnknown(attempt: ListingDeliveryAttempt): void;
}

/** A future adapter can provide a bound model above widget mounts. */
export const ListingReceiptContinuity = createContext<ListingReceiptModel | null>(null);

function sameScope(a: ListingReceiptScope, b: ListingReceiptScope) {
  return sameListingScope(a, b) && a.sellerId === b.sellerId
    && a.accountId === b.accountId && a.sessionGeneration === b.sessionGeneration;
}

function questionKey({ id, draftRevision }: ListingReceiptQuestion) {
  return JSON.stringify([id, draftRevision]);
}

function isFinal(outcome: DeliveryOutcome) {
  return outcome === 'held' || outcome === 'failed' || outcome === 'delivered';
}

function canIssueAfter(outcome: DeliveryOutcome | 'none') {
  return outcome === 'none' || outcome === 'held' || outcome === 'failed';
}

function createBinding(scope: ListingReceiptScope, readReceipts: ListingReceiptReader) {
  const receipts = new Map<string, ListingDeliveryReceipt>();
  const retained = new Map<string, RetainedDraft>();
  const turns = new Map<number, ListingReceiptQuestion>();
  const ordinals = new Map<string, number>();
  const commands = new Map<string, { key: string; number: number }>();
  const listeners = new Set<() => void>();
  let version = 0;
  let latestRead = 0;
  let ready = false;
  let active = true;
  let verifiedCheckpoint: Pick<ListingReceiptCheckpoint, 'credential' | 'owner' | 'accountId'> | undefined;

  function matchesCheckpoint(checkpoint: ListingReceiptCheckpoint, adapterScope?: ListingReceiptScope) {
    return active && sameListingScope(scope, checkpoint.scope) && scope.sessionGeneration === checkpoint.sessionGeneration
      && (checkpoint.accountId === null || scope.accountId === checkpoint.accountId)
      && (!adapterScope || sameScope(scope, adapterScope))
      && (!verifiedCheckpoint || (verifiedCheckpoint.credential === checkpoint.credential
        && verifiedCheckpoint.owner === checkpoint.owner && verifiedCheckpoint.accountId === checkpoint.accountId));
  }

  function publish() {
    version += 1;
    listeners.forEach((listener) => listener());
  }

  function linkTurn(question: ListingReceiptQuestion, ordinal: number) {
    const key = questionKey(question);
    const previous = turns.get(ordinal);
    const previousOrdinal = ordinals.get(key);
    if (!Number.isSafeInteger(ordinal) || ordinal < 1
      || (previous && questionKey(previous) !== key)
      || (previousOrdinal !== undefined && previousOrdinal !== ordinal)) return false;
    turns.set(ordinal, { ...question });
    ordinals.set(key, ordinal);
    retained.delete(key);
    return true;
  }

  function retainUnresolvedDraft(key: string, text: string) {
    const receipt = receipts.get(key);
    if (retained.has(key) || ordinals.has(key)
      || (receipt?.outcome !== 'pending' && receipt?.outcome !== 'unknown')) return;
    const question = Object.freeze({ ...receipt.attempt.question });
    retained.set(key, Object.freeze({ question, text }));
  }

  function merge({ attempt, outcome, turnOrdinal }: ListingDeliveryReceipt) {
    const key = questionKey(attempt.question);
    const previous = receipts.get(key);
    const previousNumber = previous?.attempt.number ?? 0;
    const commandOwner = commands.get(attempt.commandId);
    if (!attempt.commandId || !Number.isSafeInteger(attempt.number) || attempt.number < 1
      || (commandOwner && (commandOwner.key !== key || commandOwner.number !== attempt.number))
      || (attempt.number === previousNumber && previous?.attempt.commandId !== attempt.commandId)
      || (turnOrdinal !== undefined && !linkTurn(attempt.question, turnOrdinal))) return false;

    commands.set(attempt.commandId, { key, number: attempt.number });
    if (previous && (attempt.number < previousNumber
      || (attempt.number === previousNumber
        && (isFinal(previous.outcome) || (previous.outcome === 'unknown' && outcome === 'pending'))))) return true;

    // Preserve the local reservation object so a lost acknowledgement can still
    // be recorded after a pending read for the same attempt.
    const currentAttempt = previous && attempt.number === previousNumber
      ? previous.attempt : { ...attempt, question: { ...attempt.question } };
    receipts.set(key, { attempt: currentAttempt, outcome });
    return true;
  }

  function turnAssociation(ordinal: number, draftRevisions?: ListingTurnDraftRevisions) {
    if (turns.has(ordinal)) return 'linked';
    if (!draftRevisions) return 'unresolved';
    const { minimum, maximum } = draftRevisions;
    if (!Number.isSafeInteger(ordinal) || ordinal < 1 || !Number.isSafeInteger(minimum)
      || !Number.isSafeInteger(maximum) || minimum < 1 || maximum < minimum) return 'unresolved';
    // Revisions can rule out a draft receipt. An exact promotion or
    // authoritative readback is required to link one to a turn.
    for (const [key, { attempt: { question } }] of receipts) {
      if (!ordinals.has(key) && question.draftRevision >= minimum && question.draftRevision <= maximum) {
        return 'unresolved';
      }
    }
    return 'unlinked';
  }

  function selectedQuestion(selection: ListingReceiptSelection) {
    if (selection.kind === 'turn') {
      return turns.get(selection.ordinal)
        ?? (turnAssociation(selection.ordinal, selection.draftRevisions) === 'unlinked'
          ? { id: `turn:${selection.ordinal}`, draftRevision: 0 } : undefined);
    }
    if (selection.kind === 'retained') return retained.get(questionKey(selection.question))?.question;
    return selection.question;
  }

  const model: ListingReceiptModel = {
    subscribe(listener) {
      if (!active) return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getVersion: () => version,
    read(selection) {
      const question = selectedQuestion(selection);
      const outcome = (question && receipts.get(questionKey(question))?.outcome) ?? 'none';
      return { outcome, canIssue: active && ready && selection.kind !== 'retained' && !!question && canIssueAfter(outcome) };
    },
    retainedDrafts: (currentDraftRevision) => [...retained.values()]
      .filter(({ question }) => question.draftRevision < currentDraftRevision),
    turnAssociation,
    async refresh(draft) {
      if (!active) return;
      const matched = draft && sameScope(scope, draft.scope)
        ? { key: questionKey(draft.question), text: draft.text } : undefined;
      const readNumber = ++latestRead;
      ready = false;
      publish();
      let valid = false;
      try {
        const result = await readReceipts(scope);
        if (!active) return;
        if (result.status === 'ready' && sameScope(scope, result.scope)) {
          valid = true;
          for (const receipt of result.receipts) {
            if (!merge(receipt)) valid = false;
          }
          if (valid && matched) {
            const current = receipts.get(matched.key);
            // Only use the accepted attempt from this read. An omission or a
            // superseded attempt cannot supply the association.
            if (current && result.receipts.some(({ attempt }) => attempt.commandId === current.attempt.commandId)) {
              retainUnresolvedDraft(matched.key, matched.text);
            }
          }
        }
      } catch {
        // Transport failure leaves the existing evidence intact.
        valid = false;
      }
      if (!active) return;
      if (readNumber === latestRead) ready = valid;
      publish();
    },
    matchesCheckpoint,
    verifyCheckpoint(checkpoint, adapterScope) {
      if (!matchesCheckpoint(checkpoint, adapterScope)) return false;
      const { credential, owner, accountId } = checkpoint;
      verifiedCheckpoint = { credential, owner, accountId };
      return true;
    },
    promote(question, turnOrdinal, checkpoint, adapterScope) {
      if (!verifiedCheckpoint || !matchesCheckpoint(checkpoint, adapterScope) || !linkTurn(question, turnOrdinal)) return false;
      publish();
      return true;
    },
    reserve(selection, commandId, draft) {
      const question = selectedQuestion(selection);
      if (!question || !model.read(selection).canIssue || !commandId || commands.has(commandId)) return null;
      const key = questionKey(question);
      if (draft && (selection.kind !== 'draft' || !sameScope(scope, draft.scope)
        || questionKey(draft.question) !== key)) return null;
      const number = (receipts.get(key)?.attempt.number ?? 0) + 1;
      if (!Number.isSafeInteger(number)) return null;
      if (selection.kind === 'turn' && !linkTurn(question, selection.ordinal)) return null;
      const attempt = { question: { ...question }, number, commandId };
      receipts.set(key, { attempt, outcome: 'pending' });
      commands.set(commandId, { key, number });
      if (draft) retainUnresolvedDraft(key, draft.text);
      publish();
      return attempt;
    },
    markUnknown(attempt) {
      const key = questionKey(attempt.question);
      const current = receipts.get(key);
      if (current?.attempt !== attempt || current.outcome !== 'pending') return;
      receipts.set(key, { attempt, outcome: 'unknown' });
      publish();
    },
  };

  return {
    scope,
    model,
    retire() {
      active = false;
      verifiedCheckpoint = undefined;
      receipts.clear();
      retained.clear();
      turns.clear();
      ordinals.clear();
      commands.clear();
      publish();
      listeners.clear();
    },
  };
}

/** Keep one owner above widget remounts. Bind null on loss of authority. A
 * replacement owner starts disarmed and must reconcile from injected readback.
 * These locks cover one in-memory owner. Cross-document concurrency and lost
 * acknowledgements require server command idempotency, immutable command
 * matching, and authoritative scoped receipt lookup. */
export function createListingReceiptProvider(readReceipts: ListingReceiptReader) {
  let binding: ReturnType<typeof createBinding> | undefined;
  return {
    bind(scope: ListingReceiptScope | null): ListingReceiptModel | null {
      if (scope && binding && sameScope(scope, binding.scope)) return binding.model;
      const previous = binding;
      binding = scope ? createBinding({ ...scope }, readReceipts) : undefined;
      previous?.retire();
      return binding?.model ?? null;
    },
  };
}
