'use client';

import { createContext } from 'react';
import { bindCheckpoint, clearRetiredCheckpoint, openLiveCheckpoint, type CheckpointOptions, type FlowScope } from './checkpoint';

export type RespondAdmission = {
  options: CheckpointOptions & { scope: Extract<FlowScope, { kind: 'respond' }> };
  operation: 'start' | 'restore';
  credential: string;
  key: Uint8Array;
  /** Page-local owner at admission. A new owner needs a fresh server decision. */
  authOwner: number;
};

/** Mount an authorized adapter above routes after server lifecycle support lands.
 * The default route has no provider, storage access, or key source. */
export const RespondContinuity = createContext<RespondAdmission | null>(null);

export function openRespondCheckpoint(admission: RespondAdmission, accountId: string | null, isCurrentBinding: () => boolean) {
  const { options, operation, credential, key } = admission;
  let opening = true;
  const scopedOptions: CheckpointOptions = {
    ...options,
    authorization(scope, selector) {
      const decision = options.authorization(scope, selector);
      if (decision.status === 'active' && (!isCurrentBinding() || (opening && decision.accountId !== accountId))) {
        return { status: 'unavailable' };
      }
      return decision;
    },
  };
  let result = openLiveCheckpoint(scopedOptions, operation, credential, key);
  // Effect remounts may encounter the slot this admission already started.
  if (operation === 'start' && result.status === 'exists') {
    result = openLiveCheckpoint(scopedOptions, 'restore', credential, key);
  }
  if (result.status === 'expired' || result.status === 'revoked') clearRetiredCheckpoint(scopedOptions, credential);
  if (result.status !== 'ready') return result;
  const { checkpoint } = result;
  const restored = checkpoint.read();
  if (restored.status !== 'active' || restored.snapshot.kind !== 'respond') {
    checkpoint.release();
    return { status: 'unavailable' } as const;
  }
  const { snapshot } = restored;
  // An older draft without a submission cannot establish who originally edited it.
  if (snapshot.accountId === undefined && !snapshot.submission && snapshot.draftRevision > 0) {
    checkpoint.release();
    return { status: 'unavailable' } as const;
  }
  if (snapshot.accountId == null && snapshot.accountId !== accountId) {
    const bound = bindCheckpoint(checkpoint, { type: 'bind-response', accountId });
    if (bound?.kind !== 'respond' || bound.accountId !== accountId
      || bound.revision !== snapshot.revision + 1 || !isCurrentBinding()) {
      checkpoint.release();
      return { status: 'unavailable' } as const;
    }
    opening = false;
    return { ...result, snapshot: bound };
  }
  opening = false;
  return { ...result, snapshot };
}

export type RespondCheckpoint = Extract<ReturnType<typeof openRespondCheckpoint>, { status: 'ready' }>['checkpoint'];
