import axios, { type AxiosRequestConfig } from 'axios';
import type { OwnedRequest } from './client';
import { accessTokenSessionClaims, authSessionOwner, assertAuthSessionOwner } from '@/lib/auth-session-owner';
import { authSessionIdentity, useAuthStore } from '@/store/auth';

export const privateReadOptions = {
  adapter: 'fetch',
  fetchOptions: { cache: 'no-store' },
} satisfies AxiosRequestConfig;

export type ActorRequestScope = { actor: string; isCurrent: () => boolean };

export function actorBoundPrivateReadOptions({ actor, isCurrent }: ActorRequestScope, signal?: AbortSignal) {
  const owner = authSessionOwner();
  function assertActor() {
    assertAuthSessionOwner(owner);
    const state = useAuthStore.getState();
    if (signal?.aborted || !isCurrent() || authSessionIdentity(state) !== actor
      || accessTokenSessionClaims(state.token)?.sub !== actor) throw new axios.CanceledError();
    return state.token;
  }
  return {
    ...privateReadOptions,
    fetchOptions: { ...privateReadOptions.fetchOptions, referrerPolicy: 'no-referrer', redirect: 'error' },
    timeout: 30_000,
    signal,
    async adapter(request: OwnedRequest) {
      // Session admission invokes this adapter with the final bearer, after
      // any in-progress refresh has settled and rebound the request.
      if (request.headers.get('Authorization') !== `Bearer ${assertActor()}`) throw new axios.CanceledError();
      const response = await axios.getAdapter('fetch')(request);
      assertActor();
      return response;
    },
  } satisfies AxiosRequestConfig;
}
