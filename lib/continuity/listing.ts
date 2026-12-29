'use client';

import { createContext } from 'react';
import type { AnonymousAllAILocale, AnonymousSafeOutcome } from '@/lib/i18n/anonymous-allai';
import { clearRetiredCheckpoint, openCheckpoint, type CheckpointOptions, type FlowScope, type QualifiedListingClock } from './checkpoint';
import type { Snapshot } from './state';

export type ListingScope = Extract<FlowScope, { kind: 'listing' }>;
export type ListingQuestionResponse =
  | { body: ReadableStream<Uint8Array>; managedSignal?: AbortSignal }
  | { outcome: AnonymousSafeOutcome }
  /** `turnConflict`: the server is still answering this question (`pending`) or another one (`busy`). */
  | { interrupted: true; turnConflict?: 'pending' | 'busy' };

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
  /** Qualified server time for the mounted live reader. */
  qualifiedClock?: QualifiedListingClock;
  /** Monotonic delay to the mounted reader's upper cutoff or sample lapse. */
  qualifiedUpperCutoffDelay?: (deadline: number) => number;
  /** Bounded time left for a mounted expired draft, in milliseconds. */
  qualifiedSampleRemaining?: () => number;
  attachLiveReader?: () => () => void;
  /** Initial HTTP admission may enter auth only through a prepared return attempt. */
  requirePreparedReturn?: true;
  /** Managed transport protects uncertain turns even before a response arrives. */
  managedStream?: true;
  /** Map recognized pre-stream refusals to safe outcome codes. The provider owns server-side writer fencing. */
  streamQuestion: (question: string, locale: AnonymousAllAILocale, signal: AbortSignal) => Promise<ListingQuestionResponse>;
  prepareReturn?: (intent: ListingReturnIntent, entry: 'login' | 'register') => boolean;
  navigateReturn?: (intent: ListingReturnIntent, entry: 'login' | 'register') => boolean;
  anonymousReturn?: {
    selection: () => ListingReturnIntent | undefined;
    dismiss: () => void;
    /** True while this restored cancellation came from a refused or exhausted sign-in departure, until cleared. */
    notStarted?: () => boolean;
    /** The customer moved past the notice (edited or tried again). Display only; grants and changes nothing else. */
    clearNotice?: () => void;
  };
  recovery?: {
    matchesRevision: (revision: number) => boolean;
    acceptRevision: (revision: number) => void;
    selection: ListingQuestionSelection;
    dismissed: () => boolean;
    dismiss: () => void;
  };
  /** Fenced-writer conflict: another tab's edit is current, so this tab's text is kept here but no longer saved. */
  writerConflict?: {
    current: () => boolean;
    subscribe: (listener: () => void) => () => void;
  };
};

/** The listing route has no provider. An adapter uses null while admission is
 * missing or pending, so the widget withholds all checkpoint and legacy data. */
export const ListingContinuity = createContext<ListingAdmission | null | undefined>(undefined);

/** This tab's own question held read-only after a reload in a two-tab conflict. Grants no authority. */
export type ListingConflictTextValue = Readonly<{
  listingId: string;
  destination: string;
  question: string;
  /** Re-checks the authority the text is held under; withdraws it (and its copy action) when that fails. */
  stillCurrent: () => boolean;
}>;

/** Provided only while no admission is delivered for the route. Display and copy only. */
export const ListingConflictText = createContext<ListingConflictTextValue | undefined>(undefined);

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

export function openListingCheckpoint(admission: ListingAdmission, accountId: string | null, isCurrentBinding: () => boolean) {
  const { options, operation, credential, key } = admission;
  const liveClock = admission.recovery ? undefined : admission.qualifiedClock;
  let opening = true;
  const scopedOptions: CheckpointOptions = {
    ...options,
    authorization(scope, selector) {
      const decision = options.authorization(scope, selector);
      if (decision.status === 'active') {
        if (!opening && accountId !== null && decision.accountId !== accountId) return decision;
        if (!isCurrentBinding() || decision.accountId !== accountId) return { status: 'unavailable' };
      }
      return decision;
    },
  };
  let opened = openCheckpoint(scopedOptions, operation, credential, key, liveClock);
  if (operation === 'start' && opened.status === 'exists') {
    // The same admission may encounter its own sealed slot during a React effect remount.
    opened = openCheckpoint(scopedOptions, 'restore', credential, key, liveClock);
  }
  if ((!liveClock && opened.status === 'expired') || opened.status === 'revoked') clearRetiredCheckpoint(scopedOptions, credential);
  if (opened.status !== 'ready') return null;

  const { checkpoint } = opened;
  let restored = checkpoint.read();
  if (liveClock && operation === 'start' && restored.status === 'unavailable' && restored.clockUnavailable) {
    restored = checkpoint.read();
  }
  if (restored.status === 'active' && restored.snapshot.kind === 'listing' && restored.snapshot.accountId !== undefined
    && (!admission.recovery || admission.recovery.matchesRevision(restored.snapshot.revision))) {
    if (restored.snapshot.accountId === accountId) {
      opening = false;
      return { checkpoint, snapshot: restored.snapshot };
    }
    if (restored.snapshot.accountId === null && accountId !== null) {
      const bound = checkpoint.accept({ type: 'bind-listing', accountId });
      const readback = bound.status !== 'accepted' && bound.committed ? checkpoint.read() : undefined;
      const snapshot = bound.status === 'accepted' ? bound.snapshot : readback?.status === 'active' ? readback.snapshot : undefined;
      if (snapshot?.kind === 'listing' && snapshot.accountId === accountId
        && snapshot.revision === restored.snapshot.revision + 1 && (!liveClock || isCurrentBinding())) {
        admission.recovery?.acceptRevision(snapshot.revision);
        opening = false;
        return { checkpoint, snapshot };
      }
    }
  }
  checkpoint.release();
  return null;
}
