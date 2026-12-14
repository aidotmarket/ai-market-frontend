'use client';

import { createContext } from 'react';
import type { AnonymousAllAILocale, AnonymousSafeOutcome } from '@/lib/i18n/anonymous-allai';
import { clearRetiredCheckpoint, openCheckpoint, type CheckpointOptions, type FlowScope } from './checkpoint';
import type { ListingContactAdapter } from './listing-contact';

type ListingScope = Extract<FlowScope, { kind: 'listing' }>;
type ListingQuestionResponse = { body: ReadableStream<Uint8Array> } | { outcome: AnonymousSafeOutcome };

export type ListingAdmission = {
  options: CheckpointOptions & { scope: ListingScope };
  operation: 'start' | 'restore';
  credential: string;
  key: Uint8Array;
  authOwner: number;
  sellerContact?: ListingContactAdapter;
  /** Map recognized pre-stream refusals to safe outcome codes. The provider owns server-side writer fencing. */
  streamQuestion: (question: string, locale: AnonymousAllAILocale, signal: AbortSignal) => Promise<ListingQuestionResponse>;
};

/** The listing route has no provider. An adapter uses null while admission is
 * missing or pending, so the widget withholds all checkpoint and legacy data. */
export const ListingContinuity = createContext<ListingAdmission | null | undefined>(undefined);

export function openListingCheckpoint(admission: ListingAdmission, accountId: string | null, isCurrentBinding: () => boolean) {
  const { options, operation, credential, key } = admission;
  let opening = true;
  let sessionGeneration = '';
  const scopedOptions: CheckpointOptions = {
    ...options,
    authorization(scope, selector) {
      const decision = options.authorization(scope, selector);
      if (decision.status === 'active') {
        if (!opening && accountId !== null && decision.accountId !== accountId) return decision;
        if (!isCurrentBinding() || decision.accountId !== accountId) return { status: 'unavailable' };
        if (opening) sessionGeneration = decision.sessionGeneration;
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
      return { checkpoint, snapshot: restored.snapshot, sessionGeneration };
    }
    if (restored.snapshot.accountId === null && accountId !== null) {
      const bound = checkpoint.accept({ type: 'bind-listing', accountId });
      if (bound.status === 'accepted' && bound.snapshot.kind === 'listing') {
        opening = false;
        return { checkpoint, snapshot: bound.snapshot, sessionGeneration };
      }
    }
  }
  checkpoint.release();
  return null;
}
