'use client';

import { createContext } from 'react';
import type { FlowScope } from './checkpoint';

export type ListingReceiptScope = Readonly<Extract<FlowScope, { kind: 'listing' }> & {
  sellerId: string;
  accountId: string;
  sessionGeneration: string;
}>;

/** The adapter supplies a stable ID for the exact question within its flow.
 * Keep this identity and original draft revision when adding a history turn. */
export type ListingReceiptQuestion = Readonly<{ id: string; draftRevision: number }>;
export type ListingReceiptSelection =
  | { kind: 'draft'; question: ListingReceiptQuestion }
  | { kind: 'retained'; question: ListingReceiptQuestion }
  | { kind: 'turn'; ordinal: number };

type RetainedDraft = Readonly<{ question: ListingReceiptQuestion; text: string }>;

/** The caller supplies the exact current checkpoint draft and its verified binding. */
export type MatchedListingDraft = RetainedDraft & Readonly<{ scope: ListingReceiptScope }>;

export type ListingDeliveryAttempt = Readonly<{
  question: ListingReceiptQuestion;
  number: number;
  commandId: string;
}>;

type DeliveryOutcome = 'pending' | 'unknown' | 'held' | 'failed' | 'delivered';
type ReceiptOutcome = DeliveryOutcome | 'committed';

export type ListingOpenReceiptBinding = Readonly<{
  scope: ListingReceiptScope;
  attempt: ListingDeliveryAttempt;
  targetInquiryId?: string;
}>;

export type ListingOpenReceiptResult =
  | { kind: 'committed'; inquiryId: string; messageId: string }
  | { kind: 'unresolved' | 'access-lost' };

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
  read(selection: ListingReceiptSelection): { outcome: ReceiptOutcome | 'none'; canIssue: boolean };
  refresh(draft?: MatchedListingDraft): Promise<void>;
  /** Reconcile an attempt already present through reservation or an authorized inventory. */
  reconcileOpen(
    binding: ListingOpenReceiptBinding,
    isAuthorized: () => boolean,
    lookup: (isCurrent: () => boolean) => Promise<ListingOpenReceiptResult>,
  ): Promise<ListingOpenReceiptResult>;
  retainedDrafts(currentDraftRevision: number): readonly RetainedDraft[];
  promote(question: ListingReceiptQuestion, turnOrdinal: number): boolean;
  /** Call only on explicit, independently authorized issuance. Reserves once
   * in this owner. The caller supplies a fresh, server-compatible command ID. */
  reserve(selection: ListingReceiptSelection, commandId: string, draft?: MatchedListingDraft): ListingDeliveryAttempt | null;
  markUnknown(attempt: ListingDeliveryAttempt): void;
}

/** A future adapter can provide a bound model above widget mounts. */
export const ListingReceiptContinuity = createContext<ListingReceiptModel | null>(null);

function sameScope(a: ListingReceiptScope, b: ListingReceiptScope) {
  return a.visitId === b.visitId && a.generation === b.generation && a.flowId === b.flowId
    && a.destination === b.destination && a.resourceId === b.resourceId && a.sellerId === b.sellerId
    && a.accountId === b.accountId && a.sessionGeneration === b.sessionGeneration;
}

function questionKey({ id, draftRevision }: ListingReceiptQuestion) {
  return JSON.stringify([id, draftRevision]);
}

function isFinal(outcome: ReceiptOutcome) {
  return outcome === 'held' || outcome === 'failed' || outcome === 'delivered';
}

function canIssueAfter(outcome: ReceiptOutcome | 'none') {
  return outcome === 'none' || outcome === 'held' || outcome === 'failed';
}

function immutableAttempt(attempt: ListingDeliveryAttempt) {
  return Object.freeze({ ...attempt, question: Object.freeze({ ...attempt.question }) });
}

function createBinding(scope: ListingReceiptScope, readReceipts: ListingReceiptReader) {
  const receipts = new Map<string, { attempt: ListingDeliveryAttempt; outcome: ReceiptOutcome }>();
  const retained = new Map<string, RetainedDraft>();
  const turns = new Map<number, ListingReceiptQuestion>();
  const ordinals = new Map<string, number>();
  const commands = new Map<string, { key: string; number: number }>();
  const listeners = new Set<() => void>();
  let version = 0;
  let latestRead = 0;
  let ready = false;
  let active = true;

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
        && (isFinal(previous.outcome)
          || (previous.outcome === 'committed' && outcome !== 'delivered')
          || (previous.outcome === 'unknown' && outcome === 'pending'))))) return true;

    // Preserve the local reservation object so a lost acknowledgement can still
    // be recorded after a pending read for the same attempt.
    const currentAttempt = previous && attempt.number === previousNumber
      ? previous.attempt : immutableAttempt(attempt);
    receipts.set(key, { attempt: currentAttempt, outcome });
    return true;
  }

  function selectedQuestion(selection: ListingReceiptSelection) {
    if (selection.kind === 'turn') return turns.get(selection.ordinal);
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
    async reconcileOpen(binding, isAuthorized, lookup) {
      const key = questionKey(binding.attempt.question);
      const attempt = receipts.get(key)?.attempt;
      if (!attempt || !sameScope(scope, binding.scope) || attempt.number !== binding.attempt.number
        || attempt.commandId !== binding.attempt.commandId) return { kind: 'unresolved' };

      const isCurrent = () => {
        const receipt = receipts.get(key);
        return active && receipt?.attempt === attempt
          && (receipt.outcome === 'pending' || receipt.outcome === 'unknown') && isAuthorized();
      };
      if (!isCurrent()) return { kind: 'unresolved' };
      const result = await lookup(isCurrent);
      if (!isCurrent()) return { kind: 'unresolved' };
      if (result.kind === 'committed') {
        receipts.set(key, { attempt, outcome: 'committed' });
        publish();
      }
      return result;
    },
    promote(question, turnOrdinal) {
      if (!active || !linkTurn(question, turnOrdinal)) return false;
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
      const attempt = immutableAttempt({ question, number, commandId });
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
