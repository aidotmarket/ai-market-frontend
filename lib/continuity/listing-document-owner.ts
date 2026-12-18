'use client';

import {
  authSessionOwner, authSessionOwnerSignalAvailable, installAuthSessionOwnerSignals, subscribeAuthSessionOwner,
} from '@/lib/auth-session-owner';
import { authSessionIdentity, useAuthStore } from '@/store/auth';
import { scopeMatches } from './checkpoint';
import type { ListingScope } from './listing';
import {
  createHttpListingAdmissionProvider, settledAnonymousListingOwner, type HttpListingAdmissionDependencies,
  type ListingAdmissionOrigin, type ListingAdmissionProvider, type ListingAdmissionResource,
} from './listing-admission';
import type { ListingInitialGrant, ListingReturnOperation } from './listing-admission-http';
import { createListingCheckpointWriters, type ListingCheckpointOwner } from './listing-checkpoint-writer';

type ListingDocumentAction =
  | { action: 'start' }
  | { action: 'restore'; scope: ListingScope }
  | { action: 'current'; scope: ListingScope; grant: Omit<ListingInitialGrant, 'credential'> }
  | { action: 'prepare' | 'cancel'; scope: ListingScope; operation: ListingReturnOperation };

export type ListingDocumentDecision = ListingAdmissionOrigin & { routeVisit: symbol } & ListingDocumentAction;

export type ListingDocumentDependencies = Required<Pick<HttpListingAdmissionDependencies,
  'deployment' | 'abandon' | 'abandonBootstrap'>> & {
  /** Independently establish visit, resource and operation authority. 'revoked' is a final scope decision. */
  decide: (request: ListingDocumentDecision) => 'active' | 'revoked' | undefined;
  /** Notify synchronously before an old decision can be observed again. Includes loss as well as recovery. */
  subscribe: (invalidate: () => void) => () => void;
  /** Independent, dormant owner. A readback decision supplies no writer lease. */
  checkpointOwner?: ListingCheckpointOwner;
};

const owners = new WeakMap<Document, ListingAdmissionProvider>();

/** Create once above routes. The document owner fences local work and delegates permission and cleanup. */
export function createMarketplaceListingDocumentOwner(document: Document, deps: ListingDocumentDependencies): ListingAdmissionProvider {
  const existing = owners.get(document);
  if (existing) return existing;
  const win = document.defaultView;
  const resources = new Map<symbol, ListingAdmissionResource>();
  const revoked: ListingScope[] = [];
  let pathname: string | null = null;
  let routeVisit = Symbol();
  let version = 0;
  let disposed = false;
  let notify: (() => void) | undefined;
  let authority: { unsubscribe?: () => void } | undefined;

  function currentResource() {
    return resources.size === 1 ? resources.values().next().value : undefined;
  }

  function matches(origin: ListingAdmissionOrigin, accountId: string | null = null) {
    const resource = currentResource();
    const auth = useAuthStore.getState();
    return !disposed && !!authority?.unsubscribe && authSessionOwnerSignalAvailable() && win?.document === document
      && origin.document === document && win.location.origin === deps.deployment.marketplaceOrigin
      && pathname === origin.destination && win.location.pathname === pathname
      && resource?.listingId === origin.listingId
      && resource.destination === origin.destination && origin.authOwner === authSessionOwner()
      && (accountId === null ? settledAnonymousListingOwner(auth)
        : auth.hydrated && !auth.isLoading && auth.isAuthenticated && !auth.pendingTwoFactor
          && authSessionIdentity(auth) === accountId);
  }

  function decide(origin: ListingAdmissionOrigin, request: ListingDocumentAction) {
    const scope = 'scope' in request ? request.scope : undefined;
    if (!matches(origin) || (scope && (scope.resourceId !== origin.listingId || scope.destination !== origin.destination))) return;
    if (scope && revoked.some(previous => scopeMatches(previous, scope))) return 'revoked';
    const before = version;
    try {
      const decision = deps.decide({ ...origin, ...request, routeVisit });
      if (before !== version || !matches(origin)) return;
      if (decision === 'revoked' && scope) revoked.push({ ...scope });
      return decision;
    } catch { /* Missing or uncertain authority withholds access. */ }
  }

  function invalidate() {
    if (disposed) return;
    ++version;
    notify?.();
  }

  function unwatchAuthority() {
    const unsubscribe = authority?.unsubscribe;
    authority = undefined;
    try { unsubscribe?.(); } catch { /* The old callback is already fenced. */ }
  }

  function watchAuthority() {
    unwatchAuthority();
    const watch: NonNullable<typeof authority> = {};
    authority = watch;
    const generation = authSessionOwner();
    try {
      const unsubscribe = deps.subscribe(() => {
        if (authority === watch && watch.unsubscribe && authSessionOwner() === generation) invalidate();
      });
      if (typeof unsubscribe === 'function') {
        if (authority === watch && !disposed) watch.unsubscribe = unsubscribe;
        else unsubscribe();
      }
    } catch { /* A missing subscription leaves every decision unavailable. */ }
  }

  function observeMountedResource() {
    const resource = currentResource();
    if (resource && pathname === resource.destination && !disposed) provider.observeResource(resource);
  }

  function bindResource(resource: ListingAdmissionResource) {
    if (disposed) return () => {};
    const lease = Symbol();
    resources.set(lease, { ...resource });
    routeVisit = Symbol();
    invalidate();
    // Let the route layout effect and Strict Mode's effect replay settle before discovery.
    queueMicrotask(() => { if (resources.has(lease)) observeMountedResource(); });
    return () => {
      if (!resources.delete(lease)) return;
      routeVisit = Symbol();
      invalidate();
    };
  }

  const openWriter = deps.checkpointOwner && createListingCheckpointWriters(deps.checkpointOwner, () => win!.crypto.randomUUID());
  const provider = createHttpListingAdmissionProvider(document, {
    deployment: deps.deployment,
    marketplaceOwner: {
      bindResource,
      checkpointWriter(authOwner, scope, accountId, revision, current) {
        if (!openWriter) return;
        const origin = { document, authOwner, listingId: scope.resourceId, destination: scope.destination };
        const visit = routeVisit;
        return openWriter(Object.freeze({ ...origin, routeVisit: visit, scope: Object.freeze({ ...scope }), accountId }), revision,
          () => routeVisit === visit && document.visibilityState === 'visible' && matches(origin, accountId)
            && !revoked.some(previous => scopeMatches(previous, scope)) && current(), () => version);
      },
      async resolveNavigation(origin, scope, event, signal) {
        const resolve = deps.checkpointOwner?.resolveNavigation;
        const before = version;
        const current = () => !signal.aborted && before === version && document.visibilityState === 'visible'
          && matches(origin) && !revoked.some(previous => scopeMatches(previous, scope));
        if (!resolve || !current()) return false;
        const context = Object.freeze({ ...origin, routeVisit, scope: Object.freeze({ ...scope }), accountId: null });
        let abort: (() => void) | undefined;
        try {
          const interrupted = new Promise<undefined>(done => {
            abort = () => done(undefined);
            signal.addEventListener('abort', abort, { once: true });
          });
          const result = await Promise.race([resolve(context, event, signal), interrupted]);
          return current() && (result === 'applied' || result === 'stale' || result === 'never-sent');
        } catch { return false; }
        finally { if (abort) signal.removeEventListener('abort', abort); }
      },
    },
    canStart: origin => !!openWriter && decide(origin, { action: 'start' }) === 'active',
    canRestore: (origin, scope) => decide(origin, { action: 'restore', scope }) === 'active',
    isCurrent(origin, { credential: _credential, ...grant }) {
      return decide(origin, { action: 'current', scope: grant.scope, grant }) === 'active';
    },
    returnAuthority: (origin, scope, action, operation) => decide(origin, { action, scope, operation }),
    subscribe(listener) {
      notify = listener;
      return () => { if (notify === listener) notify = undefined; };
    },
    abandon: (origin, selector) => deps.abandon(origin, selector),
    abandonBootstrap: origin => deps.abandonBootstrap(origin),
  });

  function observeRoute(next?: string | null) {
    if (disposed) return;
    if (next !== undefined && pathname !== next) {
      pathname = next;
      routeVisit = Symbol();
      if (!authority?.unsubscribe) watchAuthority();
      provider.observeRoute();
      invalidate();
      observeMountedResource();
    } else provider.observeRoute();
  }

  const popstate = () => {
    // History can withdraw a route before Next commits it. The route boundary establishes the next path.
    if (win?.location.pathname !== pathname) observeRoute(null);
  };
  const pageshow = (event: PageTransitionEvent) => { if (event.persisted) dispose(); };
  const stopSignals = installAuthSessionOwnerSignals(invalidate);
  const stopOwner = subscribeAuthSessionOwner(() => {
    if (disposed) return;
    routeVisit = Symbol();
    watchAuthority();
    invalidate();
    observeMountedResource();
  });
  const stopAuth = useAuthStore.subscribe((auth, previous) => {
    if (settledAnonymousListingOwner(auth) === settledAnonymousListingOwner(previous)
      && auth.isAuthenticated === previous.isAuthenticated && auth.user?.id === previous.user?.id
      && Boolean(auth.token) === Boolean(previous.token) && auth.pendingTwoFactor === previous.pendingTwoFactor) return;
    if (auth.isAuthenticated !== previous.isAuthenticated || authSessionIdentity(auth) !== authSessionIdentity(previous)) {
      routeVisit = Symbol();
    }
    invalidate();
    observeMountedResource();
  });
  function dispose() {
    if (disposed) return;
    disposed = true;
    provider.dispose();
    resources.clear();
    stopAuth();
    stopOwner();
    stopSignals();
    win?.removeEventListener('popstate', popstate, true);
    win?.removeEventListener('pagehide', dispose, true);
    win?.removeEventListener('pageshow', pageshow, true);
    unwatchAuthority();
  }

  win?.addEventListener('popstate', popstate, true);
  win?.addEventListener('pagehide', dispose, true);
  win?.addEventListener('pageshow', pageshow, true);
  watchAuthority();

  const owner = { ...provider, observeRoute, dispose };
  owners.set(document, owner);
  return owner;
}
