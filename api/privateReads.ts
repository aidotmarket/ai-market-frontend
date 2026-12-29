import axios, { type AxiosRequestConfig } from 'axios';
import type { OwnedRequest } from './client';
import { accessTokenSessionClaims, authSessionOwner, assertAuthSessionOwner } from '@/lib/auth-session-owner';
import { authSessionIdentity, useAuthStore } from '@/store/auth';

export const privateReadOptions = {
  adapter: 'fetch',
  fetchOptions: { cache: 'no-store' },
} satisfies AxiosRequestConfig;

export type ActorRequestScope = { actor: string; isCurrent: () => boolean };

export function bindActorRequest({ actor, isCurrent }: ActorRequestScope, signal?: AbortSignal) {
  const owner = authSessionOwner();
  function assertActor() {
    assertAuthSessionOwner(owner);
    const state = useAuthStore.getState();
    if (signal?.aborted || !isCurrent() || !actor || !state.token || authSessionIdentity(state) !== actor
      || accessTokenSessionClaims(state.token)?.sub !== actor) throw new axios.CanceledError();
    return state.token;
  }
  const options = {
    ...privateReadOptions,
    fetchOptions: { ...privateReadOptions.fetchOptions, referrerPolicy: 'no-referrer', redirect: 'error' },
    timeout: 30_000,
    signal,
    async adapter(request: OwnedRequest) {
      // Session admission invokes this adapter with the final bearer, after
      // any in-progress refresh has settled and rebound the request.
      if (request.headers.get('Authorization') !== `Bearer ${assertActor()}`) throw new axios.CanceledError();
      try {
        return await axios.getAdapter('fetch')(request);
      } finally {
        // A refusal from a retired request must never start session recovery.
        assertActor();
      }
    },
  } satisfies AxiosRequestConfig;
  return { assertActor, options };
}

export function actorBoundPrivateReadOptions(scope: ActorRequestScope, signal?: AbortSignal) {
  return bindActorRequest(scope, signal).options;
}
