'use client';

import { createContext } from 'react';
import type { AnonymousAllAILocale, AnonymousSafeOutcome } from '@/lib/i18n/anonymous-allai';
import { clearRetiredCheckpoint, openCheckpoint, type Checkpoint, type CheckpointOptions, type FlowScope } from './checkpoint';
import type { Snapshot } from './state';
import type { ListingCheckpointWriter } from './listing-checkpoint-writer';

export type ListingScope = Extract<FlowScope, { kind: 'listing' }>;
export type ListingQuestionResponse =
  | { body: ReadableStream<Uint8Array>; managedSignal?: AbortSignal }
  | { outcome: AnonymousSafeOutcome }
  | { interrupted: true };

export type ListingQuestionSelection = { kind: 'turn'; ordinal: number } | { kind: 'draft'; draftRevision: number };
export type ListingReturnIntent = {
  scope: ListingScope;
  revision: number;
  selection: ListingQuestionSelection;
};

export type ListingAdmission = {
  options: CheckpointOptions & { scope: ListingScope };
  operation: 'start' | 'restore';
  credential: string;
  key: Uint8Array;
  authOwner: number;
  /** Initial HTTP admission may enter auth only through a prepared return attempt. */
  requirePreparedReturn?: true;
  /** Managed transport protects uncertain turns even before a response arrives. */
  managedStream?: true;
  /** Presence opts into independent writer checks. A missing lease gives readback only. */
  checkpointWriter?: (revision: number) => ListingCheckpointWriter | undefined;
  /** Map recognized pre-stream refusals to safe outcome codes. The provider owns server-side writer fencing. */
  streamQuestion: (question: string, locale: AnonymousAllAILocale, signal: AbortSignal, revision?: number,
    attemptId?: string) => Promise<ListingQuestionResponse>;
  prepareReturn?: (intent: ListingReturnIntent, entry: 'login' | 'register') => boolean;
  navigateReturn?: (intent: ListingReturnIntent, entry: 'login' | 'register') => boolean;
  anonymousReturn?: {
    selection: () => ListingReturnIntent | undefined;
    dismiss: () => void;
  };
  recovery?: {
    matchesRevision: (revision: number) => boolean;
    acceptRevision: (revision: number) => void;
    selection: ListingQuestionSelection;
    dismissed: () => boolean;
    dismiss: () => void;
  };
};

/** The listing route has no provider. An adapter uses null while admission is
 * missing or pending, so the widget withholds all checkpoint and legacy data. */
export const ListingContinuity = createContext<ListingAdmission | null | undefined>(undefined);

export function listingQuestionSelectionText(snapshot: Snapshot<'listing'>, selection: ListingQuestionSelection) {
  const turn = selection.kind === 'turn' ? snapshot.turns.find(turn => turn.ordinal === selection.ordinal) : undefined;
  return selection.kind === 'draft' && snapshot.draftRevision === selection.draftRevision
    ? snapshot.draft.question : turn && turn.result.kind !== 'pending' && !turn.privateReply ? turn.question : undefined;
}

export function selectedListingQuestion(snapshot: Snapshot<'listing'>, selection: ListingQuestionSelection) {
  const text = listingQuestionSelectionText(snapshot, selection);
  return text && !isListingQuestionProtected(snapshot, text) ? text : undefined;
}

export function isListingQuestionProtected(snapshot: Snapshot<'listing'> | null, text: string) {
  const question = text.trim();
  return snapshot?.turns.some(turn => turn.privateReply && turn.question.trim() === question) ?? false;
}

export function readListingRecovery(checkpoint: Checkpoint, recovery?: ListingAdmission['recovery'], attempt = false) {
  const result = attempt ? checkpoint.recoverInterruption() : undefined;
  if (result && result.status !== 'accepted' && result.status !== 'writer-unavailable'
    && result.status !== 'storage-failed' && result.status !== 'capacity') return null;
  const read = checkpoint.read();
  if (read.status !== 'active' || read.snapshot.kind !== 'listing') return null;
  if (result?.status === 'accepted') recovery?.acceptRevision(read.snapshot.revision);
  return read.snapshot;
}

export function openListingCheckpoint(admission: ListingAdmission, accountId: string | null, isCurrentBinding: () => boolean) {
  const { options, operation, credential, key } = admission;
  let writer: ListingCheckpointWriter | undefined;
  let opening = true;
  const scopedOptions: CheckpointOptions = {
    ...options,
    ...(admission.checkpointWriter && { listingWrite: {
      canSeal: () => writer?.canSeal() === true && isCurrentBinding(),
      sealed: seal => writer?.sealed(seal),
    } }),
    authorization(scope, selector) {
      const decision = options.authorization(scope, selector);
      if (decision.status === 'active') {
        if (!opening && accountId !== null && decision.accountId !== accountId) return decision;
        if (!isCurrentBinding() || decision.accountId !== accountId) return { status: 'unavailable' };
      }
      return decision;
    },
  };
  let opened = openCheckpoint(scopedOptions, operation, credential, key);
  if (operation === 'start' && opened.status === 'exists') {
    // The same admission may encounter its own sealed slot during a React effect remount.
    opened = openCheckpoint(scopedOptions, 'restore', credential, key);
  }
  if (opened.status === 'expired' || opened.status === 'revoked') clearRetiredCheckpoint(scopedOptions, credential);
  if (opened.status !== 'ready') return null;

  const { checkpoint } = opened;
  const restored = checkpoint.read();
  if (restored.status === 'active' && restored.snapshot.kind === 'listing' && restored.snapshot.accountId !== undefined
    && (!admission.recovery || admission.recovery.matchesRevision(restored.snapshot.revision))) {
    writer = admission.checkpointWriter?.(restored.snapshot.revision);
    const snapshot = admission.checkpointWriter
      ? readListingRecovery(checkpoint, admission.recovery, !!writer && checkpoint.recoveryPending())
      : restored.snapshot;
    if (snapshot?.accountId === accountId) {
      opening = false;
      return { checkpoint, snapshot, writer };
    }
    if (snapshot?.accountId === null && accountId !== null) {
      const bound = checkpoint.accept({ type: 'bind-listing', accountId });
      if (bound.status === 'accepted' && bound.snapshot.kind === 'listing') {
        const confirmed = readListingRecovery(checkpoint);
        if (confirmed?.accountId === accountId) {
          admission.recovery?.acceptRevision(confirmed.revision);
          opening = false;
          return { checkpoint, snapshot: confirmed, writer };
        }
      }
    }
  }
  checkpoint.release();
  return null;
}
