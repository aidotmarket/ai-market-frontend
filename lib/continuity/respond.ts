'use client';

import { createContext } from 'react';
import { clearRetiredCheckpoint, openCheckpoint, type CheckpointOptions, type FlowScope } from './checkpoint';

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
  let result = openCheckpoint(scopedOptions, operation, credential, key);
  // Effect remounts may encounter the slot this admission already started.
  if (operation === 'start' && result.status === 'exists') {
    result = openCheckpoint(scopedOptions, 'restore', credential, key);
  }
  if (result.status === 'expired' || result.status === 'revoked') clearRetiredCheckpoint(scopedOptions, credential);
  opening = false;
  return result;
}

export type RespondCheckpoint = Extract<ReturnType<typeof openRespondCheckpoint>, { status: 'ready' }>['checkpoint'];
