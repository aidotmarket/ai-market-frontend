'use client';

import { createContext } from 'react';
import type { AnonymousAllAILocale, AnonymousSafeOutcome } from '@/lib/i18n/anonymous-allai';
import { clearRetiredCheckpoint, openCheckpoint, type CheckpointOptions, type FlowScope } from './checkpoint';

type ListingScope = Extract<FlowScope, { kind: 'listing' }>;
type ListingQuestionResponse = { body: ReadableStream<Uint8Array> } | { outcome: AnonymousSafeOutcome };

export type ListingSellerContactTarget = Readonly<{
  scope: Readonly<ListingScope>;
  question: string;
  draftRevision: number;
  turnOrdinal?: number;
}>;

export type ListingSellerContactMethod =
  | { kind: 'google'; mode: 'signup' | 'signin' }
  | { kind: 'email'; mode: 'signup' | 'signin'; email: string }
  | { kind: 'signed-in' };

export type ListingSellerContactOutcome =
  | 'pending' | 'delivered' | 'held' | 'unavailable' | 'interrupted' | 'unknown' | 'failed';

export type ListingSellerContactState = Readonly<{
  /** Use a pending report during an active attempt. Loss of availability disarms it. */
  availability: 'ready' | 'unavailable' | 'disabled';
  /** Current outcome for this exact target and current authenticated or anonymous binding.
   * Replace the report on each update and fence superseded attempts in the provider.
   * "delivered" requires confirmed delivery to the seller's inquiry thread. */
  report?: Readonly<{
    target: ListingSellerContactTarget;
    accountId: string | null;
    authOwner: number;
    outcome: ListingSellerContactOutcome;
  }>;
}>;

export type ListingSellerContactAdapter = {
  /** Stable snapshots and subscriptions, scoped by the provider to the current admission. */
  getSnapshot: () => ListingSellerContactState;
  subscribe: (listener: () => void) => () => void;
  /** Called only by an explicit send choice. The provider owns seller binding, same-attempt
   * auth continuation, eligibility, mediation and receipt reconciliation. Aborting disarms
   * an unissued send. Reconcile independently if the command has already been issued. */
  start: (choice: Readonly<{
    target: ListingSellerContactTarget;
    method: ListingSellerContactMethod;
    accountId: string | null;
    authOwner: number;
    request_seller: true;
  }>, signal: AbortSignal) => void | Promise<void>;
};

export function sameListingScope(a: ListingScope, b: ListingScope) {
  return a.resourceId === b.resourceId && a.destination === b.destination
    && a.visitId === b.visitId && a.generation === b.generation && a.flowId === b.flowId;
}

export type ListingAdmission = {
  options: CheckpointOptions & { scope: ListingScope };
  operation: 'start' | 'restore';
  credential: string;
  key: Uint8Array;
  authOwner: number;
  sellerContact?: ListingSellerContactAdapter;
  /** Map recognized pre-stream refusals to safe outcome codes. The provider owns server-side writer fencing. */
  streamQuestion: (question: string, locale: AnonymousAllAILocale, signal: AbortSignal) => Promise<ListingQuestionResponse>;
};

/** The listing route has no provider. An adapter uses null while admission is
 * missing or pending, so the widget withholds all checkpoint and legacy data. */
export const ListingContinuity = createContext<ListingAdmission | null | undefined>(undefined);

export function openListingCheckpoint(admission: ListingAdmission, accountId: string | null, isCurrentBinding: () => boolean) {
  const { options, operation, credential, key } = admission;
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
  let opened = openCheckpoint(scopedOptions, operation, credential, key);
  if (operation === 'start' && opened.status === 'exists') {
    // The same admission may encounter its own sealed slot during a React effect remount.
    opened = openCheckpoint(scopedOptions, 'restore', credential, key);
  }
  if (opened.status === 'expired' || opened.status === 'revoked') clearRetiredCheckpoint(scopedOptions, credential);
  if (opened.status !== 'ready') return null;

  const { checkpoint } = opened;
  const restored = checkpoint.read();
  if (restored.status === 'active' && restored.snapshot.kind === 'listing' && restored.snapshot.accountId !== undefined) {
    if (restored.snapshot.accountId === accountId) {
      opening = false;
      return { checkpoint, snapshot: restored.snapshot };
    }
    if (restored.snapshot.accountId === null && accountId !== null) {
      const bound = checkpoint.accept({ type: 'bind-listing', accountId });
      if (bound.status === 'accepted' && bound.snapshot.kind === 'listing') {
        opening = false;
        return { checkpoint, snapshot: bound.snapshot };
      }
    }
  }
  checkpoint.release();
  return null;
}
