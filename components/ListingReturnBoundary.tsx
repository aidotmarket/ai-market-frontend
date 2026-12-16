'use client';

import { useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { authSessionOwner, subscribeAuthSessionOwner } from '@/lib/auth-session-owner';
import { openCheckpoint, scopeMatches } from '@/lib/continuity/checkpoint';
import { ListingContinuity, selectedListingQuestion, type ListingAdmission, type ListingReturnIntent } from '@/lib/continuity/listing';
import { isRevision } from '@/lib/continuity/state';
import { validateListingRedirect } from '@/lib/redirect';
import { authSessionIdentity, useAuthStore } from '@/store/auth';

type Completion = Readonly<{
  status: 'completed';
  id: string;
  method: 'oauth' | 'magic-link' | 'verified-email-sign-in';
  accountId: string;
  intent: ListingReturnIntent;
  admission: ListingAdmission;
}>;

type Origin = Readonly<{ document: Document; pathname: string }>;

export type ListingReturnAdapter = {
  /** Associate the selection with the originating auth attempt. This intent carries no text. */
  prepare: (intent: ListingReturnIntent, entry: 'login' | 'register', origin: Origin) => boolean;
  reconcile: (origin: Origin, signal: AbortSignal) => Promise<Completion | {
    status: 'pending' | 'expired' | 'wrong-flow' | 'interrupted' | 'unavailable';
  }>;
  /** Confirm the exact result still owns the originating document and route visit. */
  isCurrent: (completion: Completion, origin: Origin) => boolean;
  /** Signal when the current decision may have changed, including while foregrounded. */
  subscribe: (invalidate: () => void) => () => void;
};

type ReturnVisit = {
  identity: string;
  path: string;
  destination: string;
  accountId: string;
  revision: number;
  landed: boolean;
  retired: boolean;
  dismissed: boolean;
};

// Keep only replay fences across React remounts of the same injected document adapter.
type DocumentAttempts = {
  visits: Map<string, ReturnVisit>;
  launch?: {
    identity: string;
    destination: string;
    retired: boolean;
    completedId?: string;
    registration?: 'expected' | 'open' | 'closed';
  };
};
const attempts = new WeakMap<ListingReturnAdapter, DocumentAttempts>();

function documentAttempts(adapter: ListingReturnAdapter): DocumentAttempts {
  const existing = attempts.get(adapter);
  if (existing) return existing;
  const created = { visits: new Map<string, ReturnVisit>() };
  attempts.set(adapter, created);
  return created;
}

function intentIdentity({ scope, revision, selection }: ListingReturnIntent) {
  return JSON.stringify([scope.visitId, scope.generation, scope.flowId, scope.resourceId, scope.destination,
    revision, selection.kind, selection.kind === 'turn' ? selection.ordinal : selection.draftRevision]);
}

function isAuthLanding(path: string) {
  return path === '/dashboard' || path === '/listings';
}

function isAuthReturnRoute(path: string) {
  return isAuthLanding(path) || ['/login', '/register', '/auth/verify'].includes(path)
    || /^\/auth\/oauth\/[^/]+\/callback$/.test(path);
}

function binding() {
  const auth = useAuthStore.getState();
  return { owner: authSessionOwner(), hydrated: auth.hydrated,
    account: auth.isAuthenticated ? authSessionIdentity(auth) : null, verified: Boolean(auth.user?.email_verified_at) };
}

export function ListingReturnBoundary({ adapter, initialAdmission, children }: {
  adapter: ListingReturnAdapter;
  initialAdmission?: ListingAdmission;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  // Next can change only the registration query while leaving the route mounted.
  const registrationSearch = pathname === '/register' ? searchParams?.toString() : undefined;
  const [delivery, setDelivery] = useState<{ path: string; adapter: ListingReturnAdapter; admission: ListingAdmission } | null>(null);

  const initial = useMemo(() => {
    if (!initialAdmission || initialAdmission.options.scope.destination !== pathname) return null;
    return {
      ...initialAdmission,
      prepareReturn(intent, entry) {
        if (document.visibilityState !== 'visible' || window.location.pathname !== pathname
          || !scopeMatches(intent.scope, initialAdmission.options.scope)) return false;
        try {
          if (!adapter.prepare(intent, entry, { document, pathname })) return false;
          documentAttempts(adapter).launch = {
            identity: intentIdentity(intent), destination: pathname, retired: false,
            registration: entry === 'register' ? 'expected' : undefined,
          };
          return true;
        } catch {
          return false;
        }
      },
    } satisfies ListingAdmission;
  }, [adapter, initialAdmission, pathname]);

  useLayoutEffect(() => {
    if (!pathname) return;
    const origin = { document, pathname };
    const state = documentAttempts(adapter);
    const { visits } = state;
    function observeRoute({ pathname: path, search, hash }: Location) {
      const { launch } = state;
      if (launch) {
        if (path !== launch.destination && !isAuthReturnRoute(path)) launch.retired = true;
        if (launch.registration && path === '/register') {
          if (launch.registration === 'closed' || search !== `?redirect=${encodeURIComponent(launch.destination)}` || hash) {
            launch.registration = 'closed';
            launch.retired = true;
          } else {
            launch.registration = 'open';
          }
        } else if (launch.registration === 'open' || (launch.registration === 'expected' && path !== launch.destination)) {
          launch.registration = 'closed';
        }
      }
      for (const visit of visits.values()) {
        if (path === visit.destination) visit.path = path;
        else if (path !== visit.path) visit.retired = true;
      }
    }
    let request: AbortController | undefined;
    let suspended = false;
    let live = true;
    const invalidate = () => {
      request?.abort();
      request = undefined;
      setDelivery(null);
    };

    function reconcile() {
      if (!live) return;
      invalidate();
      observeRoute(window.location);
      if (suspended || document.visibilityState !== 'visible' || window.location.pathname !== pathname) return;
      const observed = binding();
      const href = window.location.href;
      const controller = new AbortController();
      request = controller;
      function current(completion: Completion) {
        const now = binding();
        if (controller.signal.aborted || !observed.hydrated || !observed.account
          || document.visibilityState !== 'visible' || window.location.href !== href
          || !now.hydrated || now.account !== observed.account || now.owner !== observed.owner
          || (completion.method === 'verified-email-sign-in' && (!observed.verified || !now.verified))) return false;
        try {
          return adapter.isCurrent(completion, origin);
        } catch {
          return false;
        }
      }

      async function resolve() {
        const result = await adapter.reconcile(origin, controller.signal);
        if (result.status !== 'completed' || !current(result)) return;
        const { id, method, intent, accountId, admission } = result;
        const { scope, selection, revision } = intent;
        const { destination } = scope;
        const launch = state.launch;
        if (!id || !['oauth', 'magic-link', 'verified-email-sign-in'].includes(method)
          || accountId !== observed.account || admission.authOwner !== observed.owner || admission.operation !== 'restore'
          || scope.kind !== 'listing' || !scopeMatches(scope, admission.options.scope)
          || !isRevision(revision) || !destination || /[?#]/.test(destination)
          || validateListingRedirect(destination) !== destination
          // Login and callbacks own their redirects. The originating registration
          // visit can still be waiting here when auth finishes in another context.
          || (pathname !== destination && !isAuthLanding(pathname)
            && !(pathname === '/register' && launch?.registration === 'open'))) return;
        if (selection.kind !== 'turn' && selection.kind !== 'draft') return;

        const intentKey = intentIdentity(intent);
        if (launch && (launch.retired || launch.identity !== intentKey || (launch.completedId && launch.completedId !== id))) return;
        const identity = JSON.stringify([method, accountId, intentKey]);
        const existing = visits.get(id);
        if (existing && (existing.identity !== identity || existing.retired || pathname !== destination)) return;
        const visit = existing ?? { identity, path: pathname, destination, accountId, revision,
          landed: false, retired: false, dismissed: false };
        const options: ListingAdmission['options'] = {
          ...admission.options,
          authorization(checkedScope, credential) {
            if (visit.retired || !current(result)) return { status: 'unavailable' };
            const decision = admission.options.authorization(checkedScope, credential);
            return decision.status === 'active' && decision.accountId !== accountId ? { status: 'unavailable' } : decision;
          },
        };
        // Check the sealed slot without binding or changing it before either effect.
        const opened = openCheckpoint(options, 'restore', admission.credential, admission.key);
        if (opened.status !== 'ready') return;
        const read = opened.checkpoint.read();
        opened.checkpoint.release();
        if (read.status !== 'active' || read.snapshot.kind !== 'listing' || read.snapshot.accountId === undefined
          || read.snapshot.revision !== visit.revision
          || (!visit.landed && !selectedListingQuestion(read.snapshot, selection)) || !current(result)) return;

        visits.set(id, visit);
        if (launch) launch.completedId = id;
        if (pathname !== destination) {
          router.replace(destination);
          return;
        }
        visit.landed = true;
        setDelivery({ path: pathname, adapter, admission: {
          ...admission, options, prepareReturn: undefined,
          recovery: {
            matchesRevision: value => value === visit.revision,
            acceptRevision: value => { visit.revision = value; },
            selection,
            dismissed: () => visit.dismissed,
            dismiss: () => { visit.dismissed = true; },
          },
        } });
      }

      void resolve().catch(() => { /* An unresolved decision leaves recovery withheld. */ });
    }

    const hide = () => { suspended = true; invalidate(); };
    const show = () => { suspended = false; reconcile(); };
    const focus = (event: FocusEvent) => { if (event.eventPhase === Event.AT_TARGET) reconcile(); };
    const pop = () => {
      if (state.launch?.registration) state.launch.registration = 'closed';
      for (const visit of visits.values()) visit.retired = true;
      reconcile();
    };
    const stopAdapter = adapter.subscribe(reconcile);
    const stopOwner = subscribeAuthSessionOwner(reconcile);
    const stopAuth = useAuthStore.subscribe((auth, previous) => {
      if (auth.hydrated !== previous.hydrated || auth.isAuthenticated !== previous.isAuthenticated
        || authSessionIdentity(auth) !== authSessionIdentity(previous)
        || Boolean(auth.user?.email_verified_at) !== Boolean(previous.user?.email_verified_at)) {
        const { account } = binding();
        for (const visit of visits.values()) {
          if (account !== visit.accountId) visit.retired = true;
        }
        reconcile();
      }
    });
    window.addEventListener('focus', focus, true);
    window.addEventListener('pageshow', show, true);
    window.addEventListener('pagehide', hide, true);
    window.addEventListener('popstate', pop, true);
    document.addEventListener('visibilitychange', reconcile, true);
    reconcile();
    return () => {
      live = false;
      request?.abort();
      observeRoute(window.location);
      stopAdapter();
      stopOwner();
      stopAuth();
      window.removeEventListener('focus', focus, true);
      window.removeEventListener('pageshow', show, true);
      window.removeEventListener('pagehide', hide, true);
      window.removeEventListener('popstate', pop, true);
      document.removeEventListener('visibilitychange', reconcile, true);
    };
  }, [adapter, pathname, registrationSearch, router]);

  const admission = delivery?.path === pathname && delivery.adapter === adapter ? delivery.admission : initial;
  return <ListingContinuity.Provider value={admission}>{children}</ListingContinuity.Provider>;
}
