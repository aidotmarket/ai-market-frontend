'use client';

import {
  authSessionOwner, authSessionOwnerSignalAvailable, installAuthSessionOwnerSignals, subscribeAuthSessionOwner,
} from '@/lib/auth-session-owner';
import { useAuthStore } from '@/store/auth';
import { scopeMatches } from './checkpoint';
import type { ListingScope } from './listing';
import {
  createHttpListingAdmissionProvider, listingScopeRestriction, settledAnonymousListingOwner, type HttpListingAdmissionDependencies,
  type ListingAdmissionOrigin, type ListingAdmissionProvider, type ListingAdmissionResource, type ListingNavigationResolution,
  type ListingScopeRestriction,
} from './listing-admission';
import type { ListingInitialGrant, ListingReturnOperation } from './listing-admission-http';

type ListingDocumentAction =
  | { action: 'start' }
  | { action: 'restore'; scope: ListingScope }
  | { action: 'current'; scope: ListingScope; grant: Omit<ListingInitialGrant, 'credential'> }
  | { action: 'prepare' | 'cancel'; scope: ListingScope; operation: ListingReturnOperation };

export type ListingDocumentDecision = ListingAdmissionOrigin & { routeVisit: symbol } & ListingDocumentAction;

type NavigationResolutionRequest = ListingAdmissionOrigin & {
  routeVisit: symbol;
  scope: ListingScope;
  operation: ListingReturnOperation;
};

export type ListingDocumentDependencies = Required<Pick<HttpListingAdmissionDependencies,
  'deployment' | 'abandon' | 'abandonBootstrap'>> & {
  /** Independently establish visit, resource and operation authority. 'revoked' is a final scope decision. */
  decide: (request: ListingDocumentDecision) => 'active' | 'revoked' | undefined;
  /** Independently resolve this exact departure for the current visit, including after replacement. */
  resolveNavigation?: (request: NavigationResolutionRequest, signal: AbortSignal) => Promise<ListingNavigationResolution>;
  /** Notify synchronously before an old decision can be observed again. Includes loss as well as recovery. */
  subscribe: (invalidate: () => void) => () => void;
};

/** One provider lifetime. A BFCache restoration retires it and starts a restore-only successor. */
type Generation = {
  provider: ListingAdmissionProvider;
  successor: boolean;
  retired: boolean;
  version: number;
  routeVisit: symbol;
  notify?: () => void;
  authority?: { unsubscribe?: () => void };
  relay?: () => void;
};

const owners = new WeakMap<Document, ListingAdmissionProvider>();

/** Create once above routes. The document owner fences local work and delegates permission and cleanup. */
export function createMarketplaceListingDocumentOwner(document: Document, deps: ListingDocumentDependencies): ListingAdmissionProvider {
  const existing = owners.get(document);
  if (existing) return existing;
  const win = document.defaultView;
  const resources = new Map<symbol, ListingAdmissionResource>();
  // One restriction record per scope outlives every generation of this document. It only narrows later access.
  const restrictions: ListingScopeRestriction[] = [];
  const listeners = new Set<() => void>();
  let pathname: string | null = null;
  let disposed = false;

  function currentResource() {
    return resources.size === 1 ? resources.values().next().value : undefined;
  }

  // Confirmed expiry is enforced by each later generation at discovery. The live reader can still copy at cutoff.
  function revoked(scope: ListingScope) {
    return !!restrictions.find(restriction => scopeMatches(restriction.scope, scope))?.revoked;
  }

  function live(gen: Generation) {
    return gen === current && !gen.retired && !disposed;
  }

  function matches(gen: Generation, origin: ListingAdmissionOrigin) {
    const resource = currentResource();
    return live(gen) && !!gen.authority?.unsubscribe && authSessionOwnerSignalAvailable() && win?.document === document
      && origin.document === document && win.location.origin === deps.deployment.marketplaceOrigin
      && pathname === origin.destination && win.location.pathname === pathname
      && resource?.listingId === origin.listingId
      && resource.destination === origin.destination && origin.authOwner === authSessionOwner()
      && settledAnonymousListingOwner(useAuthStore.getState());
  }

  function decide(gen: Generation, origin: ListingAdmissionOrigin, request: ListingDocumentAction) {
    const scope = 'scope' in request ? request.scope : undefined;
    // A restored document only recovers existing sealed work. It never starts a replacement question.
    if ((gen.successor && request.action === 'start') || !matches(gen, origin)
      || (scope && (scope.resourceId !== origin.listingId || scope.destination !== origin.destination))) return;
    if (scope && revoked(scope)) return 'revoked';
    const before = gen.version;
    try {
      const decision = deps.decide({ ...origin, ...request, routeVisit: gen.routeVisit });
      if (before !== gen.version || !matches(gen, origin)) return;
      if (decision === 'revoked' && scope) listingScopeRestriction(restrictions, scope).revoked = true;
      return decision;
    } catch { /* Missing or uncertain authority withholds access. */ }
  }

  function invalidate(gen: Generation = current) {
    if (!live(gen)) return;
    ++gen.version;
    gen.notify?.();
  }

  function unwatchAuthority(gen: Generation) {
    const unsubscribe = gen.authority?.unsubscribe;
    gen.authority = undefined;
    try { unsubscribe?.(); } catch { /* The old callback is already fenced. */ }
  }

  function watchAuthority(gen: Generation) {
    unwatchAuthority(gen);
    if (!live(gen)) return;
    const watch: NonNullable<Generation['authority']> = {};
    gen.authority = watch;
    const owner = authSessionOwner();
    try {
      const unsubscribe = deps.subscribe(() => {
        if (gen.authority === watch && watch.unsubscribe && authSessionOwner() === owner) invalidate(gen);
      });
      if (typeof unsubscribe === 'function') {
        if (gen.authority === watch && live(gen)) watch.unsubscribe = unsubscribe;
        else unsubscribe();
      }
    } catch { /* A missing subscription leaves every decision unavailable. */ }
  }

  function observeMountedResource(gen: Generation = current) {
    const resource = currentResource();
    if (resource && pathname === resource.destination && live(gen)) gen.provider.observeResource(resource);
  }

  // Leases belong to mounted widgets, which survive BFCache. Every generation reads the same leases.
  function bindResource(resource: ListingAdmissionResource) {
    if (disposed) return () => {};
    const lease = Symbol();
    resources.set(lease, { ...resource });
    current.routeVisit = Symbol();
    invalidate();
    // Let the route layout effect and Strict Mode's effect replay settle before discovery.
    queueMicrotask(() => { if (resources.has(lease)) observeMountedResource(); });
    return () => {
      if (!resources.delete(lease)) return;
      const gen = current;
      gen.routeVisit = Symbol();
      invalidate(gen);
      // Removing a conflicting lease can leave one eligible resource. Discovery reads it once and never after disposal.
      queueMicrotask(() => { if (resources.size === 1) observeMountedResource(gen); });
    };
  }

  function emit(gen: Generation) {
    if (gen === current) listeners.forEach(listener => listener());
  }

  function relay(gen: Generation) {
    if (gen.relay || !listeners.size) return;
    try { gen.relay = gen.provider.subscribe(() => emit(gen)); } catch { /* The snapshot stays closed. */ }
  }

  function unrelay(gen: Generation) {
    const stop = gen.relay;
    gen.relay = undefined;
    try { stop?.(); } catch { /* The retired provider is already fenced. */ }
  }

  function createGeneration(successor: boolean): Generation {
    const gen = { successor, retired: false, version: 0, routeVisit: Symbol() } as Generation;
    gen.provider = createHttpListingAdmissionProvider(document, {
      deployment: deps.deployment,
      marketplaceOwner: {
        bindResource,
        restrictions,
        async resolveNavigation(origin, scope, operation, signal) {
          const before = gen.version;
          const fresh = () => !signal.aborted && before === gen.version && document.visibilityState === 'visible'
            && matches(gen, origin) && scope.resourceId === origin.listingId && scope.destination === origin.destination
            && !revoked(scope);
          if (!fresh()) return;
          const result = await deps.resolveNavigation?.({ ...origin, scope, operation, routeVisit: gen.routeVisit }, signal);
          if (fresh()) return result;
        },
      },
      canStart: origin => decide(gen, origin, { action: 'start' }) === 'active',
      canRestore: (origin, scope) => decide(gen, origin, { action: 'restore', scope }) === 'active',
      isCurrent(origin, { credential: _credential, ...grant }) {
        return decide(gen, origin, { action: 'current', scope: grant.scope, grant }) === 'active';
      },
      returnAuthority: (origin, scope, action, operation) => decide(gen, origin, { action, scope, operation }),
      subscribe(listener) {
        if (gen.retired) return () => {};
        gen.notify = listener;
        return () => { if (gen.notify === listener) gen.notify = undefined; };
      },
      abandon: (origin, selector) => deps.abandon(origin, selector),
      abandonBootstrap: origin => deps.abandonBootstrap(origin),
    });
    return gen;
  }

  let current = createGeneration(false);

  /** Permanently withdraw this generation: zero keys, abort work and drop its authority subscription. */
  function retireGeneration(gen: Generation) {
    if (gen.retired) return;
    ++gen.version;
    gen.retired = true;
    gen.notify = undefined;
    try { gen.provider.dispose(); } catch { /* Disposal failures leave the generation retired. */ }
    unrelay(gen);
    unwatchAuthority(gen);
    emit(gen);
  }

  /** Runs once per restoration from the page-local auth owner, after it advanced, in either listener order. */
  function restoreGeneration() {
    let gen: Generation;
    try { gen = createGeneration(true); } catch { return; }
    current = gen;
    watchAuthority(gen);
    relay(gen);
    emit(gen);
    // Let the remaining listeners for this restoration run before discovery.
    queueMicrotask(() => observeMountedResource(gen));
  }

  function observeRoute(next?: string | null) {
    if (disposed) return;
    const gen = current;
    if (next !== undefined && pathname !== next) {
      pathname = next;
      if (gen.retired) return;
      gen.routeVisit = Symbol();
      if (!gen.authority?.unsubscribe) watchAuthority(gen);
      gen.provider.observeRoute();
      invalidate(gen);
      observeMountedResource(gen);
    } else if (!gen.retired) gen.provider.observeRoute();
  }

  const popstate = () => {
    // History can withdraw a route before Next commits it. The route boundary establishes the next path.
    if (win?.location.pathname !== pathname) observeRoute(null);
  };
  // A page entering BFCache retires only the current generation. Any other departure ends the owner.
  const pagehide = (event: Event) => {
    if ((event as PageTransitionEvent).persisted === true) retireGeneration(current);
    else dispose();
  };
  const stopSignals = installAuthSessionOwnerSignals(() => invalidate());
  const stopOwner = subscribeAuthSessionOwner(change => {
    const gen = current;
    // A persisted pageshow advances the owner. Only a generation retired by a persisted pagehide has a successor.
    if (change === 'restore' && gen.retired && !disposed) return restoreGeneration();
    if (!live(gen)) return;
    gen.routeVisit = Symbol();
    watchAuthority(gen);
    invalidate(gen);
    observeMountedResource(gen);
  });
  const stopAuth = useAuthStore.subscribe((auth, previous) => {
    if (settledAnonymousListingOwner(auth) === settledAnonymousListingOwner(previous)
      && auth.isAuthenticated === previous.isAuthenticated && auth.user?.id === previous.user?.id
      && Boolean(auth.token) === Boolean(previous.token) && auth.pendingTwoFactor === previous.pendingTwoFactor) return;
    invalidate();
    observeMountedResource();
  });

  function dispose() {
    if (disposed) return;
    retireGeneration(current);
    disposed = true;
    resources.clear();
    stopAuth();
    stopOwner();
    stopSignals();
    win?.removeEventListener('popstate', popstate, true);
    win?.removeEventListener('pagehide', pagehide, true);
  }

  win?.addEventListener('popstate', popstate, true);
  win?.addEventListener('pagehide', pagehide, true);
  watchAuthority(current);

  const firstReturn = current.provider.navigateReturn;
  const owner: ListingAdmissionProvider = {
    subscribe(listener) {
      listeners.add(listener);
      relay(current);
      return () => {
        if (!listeners.delete(listener) || listeners.size) return;
        unrelay(current);
      };
    },
    snapshot: () => current.provider.snapshot(),
    canEdit: resource => live(current) && current.provider.canEdit(resource),
    edit(resource, question) { if (live(current)) current.provider.edit(resource, question); },
    observeRoute,
    observeResource(resource) { if (live(current)) current.provider.observeResource(resource); },
    bindResource,
    dispose,
    // Each admission is bound to the generation that published it, so a stale admission is refused.
    navigateReturn: firstReturn ? (admission, intent, entry, launch) => {
      const gen = current;
      return live(gen) && !!gen.provider.navigateReturn && gen.provider.navigateReturn(admission, intent, entry, launch);
    } : firstReturn,
  };
  owners.set(document, owner);
  return owner;
}
