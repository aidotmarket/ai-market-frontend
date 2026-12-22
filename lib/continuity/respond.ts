'use client';

import { createContext } from 'react';
import { clearRetiredCheckpoint, openCheckpoint, scopeMatches, type CheckpointOptions, type FlowScope } from './checkpoint';

type RespondScope = Extract<FlowScope, { kind: 'respond' }>;

export type RespondSetupIntent = {
  scope: RespondScope;
  accountId: string;
  revision: number;
};

export type RespondSetupNavigation = {
  /** Acknowledge a deliberate departure under current authority for this exact revision. */
  prepare: (intent: RespondSetupIntent, from: string, to: string) => boolean;
  /** Revoke the handoff and any pending acknowledgement synchronously, then withdraw its intent. */
  abandon: (intent: RespondSetupIntent) => void;
  /** Independent, current authorization for this document and route visit. */
  isCurrent: (intent: RespondSetupIntent, route: string) => boolean;
  /** Notify after updating exact-route authority on arrival, history traversal, or revocation. */
  subscribe: (invalidate: () => void) => () => void;
};

export type RespondAdmission = {
  options: CheckpointOptions & { scope: RespondScope };
  operation: 'start' | 'restore';
  credential: string;
  key: Uint8Array;
  /** Page-local owner at admission. A new owner needs a fresh server decision. */
  authOwner: number;
  sellerSetup?: {
    navigation: RespondSetupNavigation;
    /** Present on independently authorized setup and return admissions. */
    intent?: RespondSetupIntent;
  };
};

/** Mount an authorized adapter above routes after server lifecycle support lands.
 * The default route has no provider, storage access, or key source. */
export const RespondContinuity = createContext<RespondAdmission | null>(null);

const abandonedSetupIntents = new WeakSet<RespondSetupIntent>();

export function isAbandonedRespondSetup(intent: RespondSetupIntent) {
  return abandonedSetupIntents.has(intent);
}

export function abandonRespondSetup(navigation: RespondSetupNavigation, intent: RespondSetupIntent) {
  abandonedSetupIntents.add(intent);
  try {
    navigation.abandon(intent);
    return true;
  } catch {
    return false;
  }
}

export function isCurrentRespondSetup(navigation: RespondSetupNavigation, intent: RespondSetupIntent, route: string) {
  try {
    return !isAbandonedRespondSetup(intent) && navigation.isCurrent(intent, route) === true;
  } catch {
    return false;
  }
}

export function prepareRespondSetup(navigation: RespondSetupNavigation, intent: RespondSetupIntent, from: string, to: string) {
  try {
    return !isAbandonedRespondSetup(intent) && navigation.prepare(intent, from, to) === true;
  } catch {
    return false;
  }
}

export function openRespondCheckpoint(admission: RespondAdmission, accountId: string | null, isCurrentBinding: () => boolean, setupRoute?: string) {
  const { options, operation, credential, key, sellerSetup } = admission;
  if (sellerSetup?.intent && (isAbandonedRespondSetup(sellerSetup.intent) || operation !== 'restore' || !setupRoute
    || !scopeMatches(options.scope, sellerSetup.intent.scope))) return { status: 'unavailable' } as const;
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
  if (result.status !== 'ready') return result;
  const { checkpoint } = result;
  const restored = checkpoint.read();
  if (restored.status !== 'active' || restored.snapshot.kind !== 'respond') {
    checkpoint.release();
    return { status: 'unavailable' } as const;
  }
  const { snapshot } = restored;
  if (sellerSetup?.intent && (!setupRoute || accountId !== sellerSetup.intent.accountId
    || snapshot.accountId !== accountId || !snapshot.draft.open || snapshot.revision !== sellerSetup.intent.revision
    || !isCurrentRespondSetup(sellerSetup.navigation, sellerSetup.intent, setupRoute) || !isCurrentBinding())) {
    checkpoint.release();
    return { status: 'unavailable' } as const;
  }
  // An older draft without a submission cannot establish who originally edited it.
  if (snapshot.accountId === undefined && !snapshot.submission && snapshot.draftRevision > 0) {
    checkpoint.release();
    return { status: 'unavailable' } as const;
  }
  if (snapshot.accountId == null && snapshot.accountId !== accountId) {
    const bound = checkpoint.accept({ type: 'bind-response', accountId });
    if (bound.status !== 'accepted' || bound.snapshot.kind !== 'respond') {
      checkpoint.release();
      return { status: 'unavailable' } as const;
    }
    return { ...result, snapshot: bound.snapshot };
  }
  return { ...result, snapshot };
}

export type RespondCheckpoint = Extract<ReturnType<typeof openRespondCheckpoint>, { status: 'ready' }>['checkpoint'];
