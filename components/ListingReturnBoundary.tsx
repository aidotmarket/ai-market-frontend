'use client';

import { useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { authSessionOwner, subscribeAuthSessionOwner } from '@/lib/auth-session-owner';
import { openCheckpoint, scopeMatches } from '@/lib/continuity/checkpoint';
import { ListingSignupNavigation } from '@/lib/continuity/listing-auth-navigation';
import { ListingContinuity, selectedListingQuestion, type ListingAdmission, type ListingReturnIntent } from '@/lib/continuity/listing';
import { isRevision } from '@/lib/continuity/state';
import { validateListingRedirect } from '@/lib/redirect';
import { authSessionIdentity, useAuthStore } from '@/store/auth';

type Completion = Readonly<{
  status: 'completed';
  id: string;
  method: 'oauth' | 'magic-link' | 'verified-email-sign-in' | 'password' | 'password-2fa';
  accountId: string;
  intent: ListingReturnIntent;
  admission: ListingAdmission;
  /** Exact revision independently authorized for account-bound readback after document replacement. */
  readbackRevision?: number;
}>;

type Origin = Readonly<{ document: Document; pathname: string }>;

export type ListingReturnAdapter = {
  /** Associate the selection with the originating auth attempt. This intent carries no text. */
  prepare: (intent: ListingReturnIntent, entry: 'login' | 'register', origin: Origin) => boolean;
  reconcile: (origin: Origin, signal: AbortSignal) => Promise<Completion | {
    status: 'pending' | 'expired' | 'wrong-flow' | 'interrupted' | 'unavailable';
  }>;
  /** Confirm current authority for this document and route. Return false whenever freshness is uncertain. */
  isCurrent: (completion: Completion, origin: Origin) => boolean;
  /** Signal when the current decision may have changed, including while foregrounded. */
  subscribe: (invalidate: () => void) => () => void;
};

type ReturnVisit = {
  identity: string;
  scope: ListingReturnIntent['scope'];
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
    scope: ListingReturnIntent['scope'];
    destination: string;
    lastPath: string;
    accountId?: string;
    retired: boolean;
    completedId?: string;
    authRoute: 'login-expected' | 'login-open' | 'register-expected' | 'register-open' | 'closed';
  };
};
const attempts = new WeakMap<Document, WeakMap<ListingReturnAdapter, DocumentAttempts>>();

function documentAttempts(adapter: ListingReturnAdapter): DocumentAttempts {
  let documentAdapters = attempts.get(document);
  if (!documentAdapters) {
    documentAdapters = new WeakMap();
    attempts.set(document, documentAdapters);
  }
  const existing = documentAdapters.get(adapter);
  if (existing) return existing;
  const created = { visits: new Map<string, ReturnVisit>() };
  documentAdapters.set(adapter, created);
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

function exactAuthRedirect(destination: string) {
  return !location.hash && new URLSearchParams(location.search).toString() === new URLSearchParams({ redirect: destination }).toString();
}

function isAuthFailure() {
  const search = new URLSearchParams(location.search);
  return !location.hash && search.size === 1
    && ['oauth_failed', 'invalid_link', 'magic_link_failed', 'two_factor_expired'].includes(search.get('error') ?? '');
}

function binding() {
  const auth = useAuthStore.getState();
  return { owner: authSessionOwner(), hydrated: auth.hydrated, authenticated: auth.isAuthenticated,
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
  const authSearch = pathname === '/login' || pathname === '/register' ? searchParams?.toString() : undefined;
  const isAuthenticated = useAuthStore(auth => auth.isAuthenticated);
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
            identity: intentIdentity(intent), scope: intent.scope, destination: pathname, lastPath: pathname, retired: false,
            authRoute: entry === 'register' ? 'register-expected' : 'login-expected',
          };
          return true;
        } catch {
          return false;
        }
      },
    } satisfies ListingAdmission;
  }, [adapter, initialAdmission, pathname]);

  const observeSignup = useMemo(() => (destination: string | null) => {
    const { launch } = documentAttempts(adapter);
    if (launch?.authRoute === 'login-open' && !launch.retired && !launch.completedId
      && pathname === '/login' && location.pathname === '/login' && destination === launch.destination
      && document.visibilityState === 'visible' && exactAuthRedirect(destination)) {
      launch.authRoute = 'register-expected';
    }
  }, [adapter, pathname]);

  useLayoutEffect(() => {
    if (!pathname) return;
    const origin = { document, pathname };
    const state = documentAttempts(adapter);
    const { visits } = state;
    function observeRoute(path: string) {
      const { launch } = state;
      if (launch && !launch.retired) {
        if (path !== launch.destination && !isAuthReturnRoute(path)) launch.retired = true;
        if (path === '/register') {
          if (['register-expected', 'register-open'].includes(launch.authRoute) && exactAuthRedirect(launch.destination)) {
            launch.authRoute = 'register-open';
          } else launch.retired = true;
        } else if (path === '/login') {
          if (isAuthFailure()) launch.authRoute = 'closed';
          else if (!exactAuthRedirect(launch.destination)) launch.retired = true;
          else if (launch.authRoute === 'login-expected') launch.authRoute = 'login-open';
          else if (launch.authRoute === 'register-open') launch.authRoute = 'closed';
        } else if (path !== launch.destination || path !== launch.lastPath) {
          launch.authRoute = 'closed';
        }
        launch.lastPath = path;
      }
      for (const visit of visits.values()) {
        if (path === visit.destination) visit.path = path;
        else if (path !== visit.path) visit.retired = true;
      }
    }
    let request: AbortController | undefined;
    let suspended = false;
    let live = true;
    let delivered: { id: string; source: ListingAdmission; current: () => boolean; usable: boolean } | undefined;
    const withdraw = () => {
      delivered = undefined;
      setDelivery(null);
    };

    function reconcile(keepConfirmed = false) {
      if (!live) return;
      request?.abort();
      observeRoute(location.pathname);
      const observed = binding();
      const { launch } = state;
      if (launch) {
        if (launch.accountId && ((observed.hydrated && !observed.authenticated)
          || (observed.account && observed.account !== launch.accountId))) {
          launch.retired = true;
        }
        if (observed.account) launch.accountId = observed.account;
      }
      for (const visit of visits.values()) {
        if ((observed.hydrated && !observed.authenticated) || (observed.account && observed.account !== visit.accountId)) {
          visit.retired = true;
        }
      }
      if (!keepConfirmed || !delivered?.usable || !delivered.current()) withdraw();
      if (suspended || document.visibilityState !== 'visible' || location.pathname !== pathname) return;
      const href = location.href;
      const controller = new AbortController();
      request = controller;
      function current(completion: Completion, destination: string) {
        const now = binding();
        if (!live || suspended || !observed.hydrated || !observed.account
          || document.visibilityState !== 'visible' || location.pathname !== pathname
          || (pathname !== destination && location.href !== href)
          || !now.hydrated || now.account !== observed.account || now.owner !== observed.owner
          || (['verified-email-sign-in', 'password', 'password-2fa'].includes(completion.method)
            && (!observed.verified || !now.verified))) return false;
        try {
          return adapter.isCurrent(completion, origin);
        } catch {
          return false;
        }
      }

      async function resolve() {
        const result = await adapter.reconcile(origin, controller.signal);
        if (controller.signal.aborted || result.status !== 'completed') return false;
        const { id, method, intent, accountId, admission, readbackRevision } = result;
        const { scope, selection, revision } = intent;
        const { destination } = scope;
        const launch = state.launch;
        if (!id || !destination || !current(result, destination)
          || !['oauth', 'magic-link', 'verified-email-sign-in', 'password', 'password-2fa'].includes(method)
          || accountId !== observed.account || admission.authOwner !== observed.owner || admission.operation !== 'restore'
          || scope.kind !== 'listing' || !scopeMatches(scope, admission.options.scope)
          || !isRevision(revision) || /[?#]/.test(destination)
          || validateListingRedirect(destination) !== destination
          || (readbackRevision !== undefined
            && (pathname !== destination || !isRevision(readbackRevision) || readbackRevision < revision))
          // Login and callbacks own their redirects. The originating registration
          // visit can still be waiting here when auth finishes in another context.
          || (pathname !== destination && !isAuthLanding(pathname)
            && !(pathname === '/register' && launch?.authRoute === 'register-open' && exactAuthRedirect(destination)))) return false;
        if (selection.kind !== 'turn' && selection.kind !== 'draft') return false;

        const intentKey = intentIdentity(intent);
        if (launch && (launch.retired || launch.identity !== intentKey || (launch.completedId && launch.completedId !== id))) return false;
        const identity = JSON.stringify([method, accountId, intentKey, readbackRevision]);
        const existing = visits.get(id);
        if (existing && (existing.identity !== identity || existing.retired || pathname !== destination)) return false;
        const visit = existing ?? { identity, scope, path: pathname, destination, accountId, revision: readbackRevision ?? revision,
          landed: false, retired: false, dismissed: false };
        const authorized = () => !visit.retired && !launch?.retired && current(result, destination);
        const authorize: ListingAdmission['options']['authorization'] = (checkedScope, credential) => {
          try {
            const decision = admission.options.authorization(checkedScope, credential);
            return decision.status === 'active' && decision.accountId !== accountId ? { status: 'unavailable' } : decision;
          } catch {
            return { status: 'unavailable' };
          }
        };
        // Check the sealed slot without binding or changing it before either effect.
        const opened = openCheckpoint({ ...admission.options, authorization: authorize }, 'restore', admission.credential, admission.key);
        if (opened.status !== 'ready') return false;
        const read = opened.checkpoint.read();
        opened.checkpoint.release();
        if (read.status !== 'active' || read.snapshot.kind !== 'listing'
          || (read.snapshot.accountId !== null && read.snapshot.accountId !== accountId)
          || (readbackRevision !== undefined && read.snapshot.accountId !== accountId)
          || read.snapshot.revision !== visit.revision
          || (!visit.landed && !selectedListingQuestion(read.snapshot, selection)
            && !(readbackRevision !== undefined && selection.kind === 'draft'
              && isRevision(selection.draftRevision) && selection.draftRevision < read.snapshot.draftRevision))
          || controller.signal.aborted || !authorized()) return false;

        visits.set(id, visit);
        if (launch) launch.completedId = id;
        if (pathname !== destination) {
          router.replace(destination);
          return true;
        }
        if (delivered?.usable && delivered.id === id && delivered.source === admission) {
          delivered.current = authorized;
          return true;
        }
        const grant = { id, source: admission, current: authorized, usable: true };
        const options: ListingAdmission['options'] = {
          ...admission.options,
          authorization(checkedScope, credential) {
            if (delivered !== grant || !grant.current()) {
              grant.usable = false;
              return { status: 'unavailable' };
            }
            const decision = authorize(checkedScope, credential);
            if (decision.status !== 'active') grant.usable = false;
            return decision;
          },
        };
        visit.landed = true;
        delivered = grant;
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
        return true;
      }

      void resolve().catch(() => false).then(accepted => {
        if (!accepted && !controller.signal.aborted && live) withdraw();
      });
    }

    const revalidate = () => reconcile();
    const hide = () => {
      suspended = true;
      request?.abort();
      // Remove the recovered view before the browser can cache this document.
      flushSync(withdraw);
    };
    const show = () => { suspended = false; reconcile(); };
    const focus = (event: FocusEvent) => { if (event.eventPhase === Event.AT_TARGET) reconcile(true); };
    const pop = () => {
      const { launch } = state;
      if (launch && (pathname !== launch.destination || location.pathname !== launch.destination)) launch.retired = true;
      reconcile(true);
    };
    const fragment = () => reconcile(true);
    const stopAdapter = adapter.subscribe(revalidate);
    const stopOwner = subscribeAuthSessionOwner(revalidate);
    const stopAuth = useAuthStore.subscribe((auth, previous) => {
      if (auth.hydrated !== previous.hydrated || auth.isAuthenticated !== previous.isAuthenticated
        || authSessionIdentity(auth) !== authSessionIdentity(previous)
        || Boolean(auth.user?.email_verified_at) !== Boolean(previous.user?.email_verified_at)) {
        reconcile();
      }
    });
    window.addEventListener('focus', focus, true);
    window.addEventListener('pageshow', show, true);
    window.addEventListener('pagehide', hide, true);
    window.addEventListener('popstate', pop, true);
    window.addEventListener('hashchange', fragment, true);
    document.addEventListener('visibilitychange', revalidate, true);
    reconcile();
    return () => {
      live = false;
      request?.abort();
      observeRoute(location.pathname);
      stopAdapter();
      stopOwner();
      stopAuth();
      window.removeEventListener('focus', focus, true);
      window.removeEventListener('pageshow', show, true);
      window.removeEventListener('pagehide', hide, true);
      window.removeEventListener('popstate', pop, true);
      window.removeEventListener('hashchange', fragment, true);
      document.removeEventListener('visibilitychange', revalidate, true);
    };
  }, [adapter, pathname, authSearch, router]);

  // A pending or retired recovery must not reopen the same slot through the start admission.
  const attemptsForDocument = typeof document === 'undefined' ? undefined : attempts.get(document)?.get(adapter);
  const launch = attemptsForDocument?.launch;
  const withholdInitial = initial && (
    (launch && (isAuthenticated || launch.retired) && scopeMatches(initial.options.scope, launch.scope))
    || (attemptsForDocument && [...attemptsForDocument.visits.values()].some(visit => scopeMatches(initial.options.scope, visit.scope)))
  );
  const admission = delivery?.path === pathname && delivery.adapter === adapter ? delivery.admission : withholdInitial ? null : initial;
  return <ListingSignupNavigation.Provider value={observeSignup}>
    <ListingContinuity.Provider value={admission}>{children}</ListingContinuity.Provider>
  </ListingSignupNavigation.Provider>;
}
