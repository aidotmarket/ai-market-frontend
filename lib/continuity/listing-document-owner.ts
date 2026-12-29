'use client';

import {
  authSessionOwner, authSessionOwnerSignalAvailable, installAuthSessionOwnerSignals, subscribeAuthSessionOwner,
} from '@/lib/auth-session-owner';
import { useAuthStore } from '@/store/auth';
import { scopeMatches } from './checkpoint';
import type { ListingScope } from './listing';
import {
  createHttpListingAdmissionProvider, settledAnonymousListingOwner, type HttpListingAdmissionDependencies,
  type ListingAdmissionOrigin, type ListingAdmissionProvider, type ListingAdmissionResource,
  type ListingAnonymousCheckpointWriter, type ListingNavigationResolution,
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
  /** A separate, empty question box may be used without opening a checkpoint. */
  canUseOrdinary?: (resource: ListingAdmissionResource) => boolean;
  /** Independently establish visit, resource and operation authority. 'revoked' is a final scope decision. */
  decide: (request: ListingDocumentDecision) => 'active' | 'revoked' | undefined;
  /** Independently resolve this exact departure for the current visit, including after replacement. */
  resolveNavigation?: (request: NavigationResolutionRequest, signal: AbortSignal) => Promise<ListingNavigationResolution>;
  /** Server-acknowledged anonymous document, edit and departure custody delivery. */
  checkpointWriter?: ListingAnonymousCheckpointWriter;
  /** Notify synchronously before an old decision can be observed again. Includes loss as well as recovery. */
  subscribe: (invalidate: () => void) => () => void;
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

  function matches(origin: ListingAdmissionOrigin) {
    const resource = currentResource();
    return !disposed && !!authority?.unsubscribe && authSessionOwnerSignalAvailable() && win?.document === document
      && origin.document === document && win.location.origin === deps.deployment.marketplaceOrigin
      && pathname === origin.destination && win.location.pathname === pathname
      && resource?.listingId === origin.listingId
      && resource.destination === origin.destination && origin.authOwner === authSessionOwner()
      && settledAnonymousListingOwner(useAuthStore.getState());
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

  const provider = createHttpListingAdmissionProvider(document, {
    deployment: deps.deployment,
    marketplaceOwner: {
      bindResource,
      async resolveNavigation(origin, scope, operation, signal) {
        const before = version;
        const current = () => !signal.aborted && before === version && document.visibilityState === 'visible'
          && matches(origin) && scope.resourceId === origin.listingId && scope.destination === origin.destination
          && !revoked.some(previous => scopeMatches(previous, scope));
        if (!current()) return;
        const result = await deps.resolveNavigation?.({ ...origin, scope, operation, routeVisit }, signal);
        if (current()) return result;
      },
      ...(deps.checkpointWriter && {
        checkpointWriter: {
          hasLivePendingWork: flowId => deps.checkpointWriter?.hasLivePendingWork?.(flowId) === true,
          ...(deps.checkpointWriter.writerConflict && { writerConflict: deps.checkpointWriter.writerConflict }),
          async deliverAcceptedEdit(origin, grant, targetRevision, isInitial, reservation, signal) {
            const before = version;
            const current = () => !signal.aborted && before === version && document.visibilityState === 'visible'
              && matches(origin) && grant.scope.resourceId === origin.listingId
              && grant.scope.destination === origin.destination
              && !revoked.some(previous => scopeMatches(previous, grant.scope));
            if (!current()) return;
            const accepted = await deps.checkpointWriter!.deliverAcceptedEdit(
              origin, grant, targetRevision, isInitial, reservation, signal,
            );
            if (current()) return accepted;
          },
          ...(deps.checkpointWriter.establishNavigationWriter && {
            async establishNavigationWriter(origin, grant, revision, signal) {
              const before = version;
              const current = () => !signal.aborted && before === version && document.visibilityState === 'visible'
                && matches(origin) && grant.scope.resourceId === origin.listingId
                && grant.scope.destination === origin.destination
                && !revoked.some(previous => scopeMatches(previous, grant.scope));
              if (!current()) return false;
              const held = await deps.checkpointWriter!.establishNavigationWriter!(origin, grant, revision, signal);
              return current() && held;
            },
          }),
          async deliverAcceptedNavigation(origin, fence, credential, operation, receipt, signal) {
            const before = version;
            const current = () => !signal.aborted && before === version && document.visibilityState === 'visible'
              && matches(origin) && fence.scope.resourceId === origin.listingId
              && fence.scope.destination === origin.destination
              && !revoked.some(previous => scopeMatches(previous, fence.scope));
            if (!current()) return false;
            const accepted = await deps.checkpointWriter!.deliverAcceptedNavigation(
              origin, fence, credential, operation, receipt, signal,
            );
            return current() && accepted;
          },
        },
      }),
    },
    canStart: origin => decide(origin, { action: 'start' }) === 'active',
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
    // Disposal stops route discovery, not restoration: a committed departure while awaiting visibility
    // cancels the reload for good, even when it arrives without popstate and the listing route returns.
    if (restore === 'awaiting-visible' && next !== undefined && next !== engaged) settleRestore('retired');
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
    invalidate();
    observeMountedResource();
  });
  // Survives disposal so a cached document restored after pagehide is still retired.
  // 'retired' is an engaged restoration whose pending reload was canceled: no reload, still fenced.
  let restore: 'live' | 'awaiting-visible' | 'reloading' | 'retired' | 'closed' = 'live';
  let engaged: string | undefined;

  // Only this exact document, still showing its engaged listing on the marketplace origin, may be reloaded.
  function stillEngaged() {
    try {
      return !!engaged && !!win && win.document === document && document.defaultView === win
        && win.location.origin === deps.deployment.marketplaceOrigin && win.location.pathname === engaged;
    } catch { return false; }
  }

  function settleRestore(next: 'reloading' | 'retired') {
    restore = next;
    // Remove in reverse of installation.
    win?.removeEventListener('pagehide', retireOnPagehide, true);
    win?.removeEventListener('popstate', reloadWhenVisible, true);
    document.removeEventListener('visibilitychange', reloadWhenVisible, true);
  }

  // Leaving again before the first visible moment cancels the pending reload for good.
  function retireOnPagehide() {
    if (restore === 'awaiting-visible') settleRestore('retired');
  }

  function reloadWhenVisible() {
    if (restore !== 'awaiting-visible') return;
    // A route or document change before the reload cancels it for good, even if the listing route returns.
    // Canceling the reload restores no authority: the document still requires a fresh replacement.
    if (!stillEngaged()) return settleRestore('retired');
    if (document.visibilityState !== 'visible') return;
    settleRestore('reloading');
    // The replacement document must obtain its own server-authorized restore from sealed tab state.
    try { win?.location.reload(); } catch { /* Without reload the retired document stays closed. */ }
  }

  const restored = (event: PageTransitionEvent) => {
    if (!event.persisted || restore !== 'live') return;
    dispose();
    win?.removeEventListener('pageshow', restored, true);
    if (!stillEngaged()) {
      restore = 'closed';
      return;
    }
    restore = 'awaiting-visible';
    document.addEventListener('visibilitychange', reloadWhenVisible, true);
    win?.addEventListener('popstate', reloadWhenVisible, true);
    win?.addEventListener('pagehide', retireOnPagehide, true);
    reloadWhenVisible();
  };

  function dispose() {
    if (disposed) return;
    disposed = true;
    try { engaged = provider.engagedDestination?.(); } catch { engaged = undefined; }
    provider.dispose();
    resources.clear();
    stopAuth();
    stopOwner();
    stopSignals();
    win?.removeEventListener('popstate', popstate, true);
    win?.removeEventListener('pagehide', dispose, true);
    unwatchAuthority();
  }

  win?.addEventListener('popstate', popstate, true);
  win?.addEventListener('pagehide', dispose, true);
  win?.addEventListener('pageshow', restored, true);
  watchAuthority();

  const owner: ListingAdmissionProvider = {
    ...provider, observeRoute, dispose,
    canUseOrdinary(resource) {
      const current = currentResource();
      return !disposed && !!authority?.unsubscribe && authSessionOwnerSignalAvailable()
        && win?.document === document
        && win.location.origin === deps.deployment.marketplaceOrigin
        && pathname === resource.destination && win.location.pathname === pathname
        && current?.destination === pathname && current.listingId === resource.listingId
        && deps.canUseOrdinary?.(resource) === true;
    },
    requiresFreshDocument: () => restore === 'awaiting-visible' || restore === 'reloading' || restore === 'retired',
  };
  owners.set(document, owner);
  return owner;
}
