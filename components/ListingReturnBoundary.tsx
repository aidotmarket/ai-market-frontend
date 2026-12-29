'use client';

import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { authSessionOwner, subscribeAuthSessionOwner } from '@/lib/auth-session-owner';
import { openCheckpoint, scopeMatches } from '@/lib/continuity/checkpoint';
import { ListingSignupNavigation } from '@/lib/continuity/listing-auth-navigation';
import {
  stageListingPasswordSignupTransition,
  syncListingPasswordSignupTransition,
} from '@/lib/continuity/listing-password-auth';
import { ListingConflictText, ListingContinuity, listingQuestionSelectionText, selectedListingQuestion, type ListingAdmission, type ListingConflictTextValue, type ListingReturnIntent } from '@/lib/continuity/listing';
import { isRevision, type Snapshot } from '@/lib/continuity/state';
import { validateListingRedirect } from '@/lib/redirect';
import { authSessionIdentity, useAuthStore } from '@/store/auth';
import { emptyListingAdmission, ListingAdmissionInput, ListingAdmissionResourceOwner, settledAnonymousListingOwner,
  type ListingAdmissionProvider } from '@/lib/continuity/listing-admission';

type Completion = Readonly<{
  status: 'completed';
  id: string;
  method: 'oauth' | 'magic-link' | 'verified-email-sign-in' | 'password' | 'password-2fa';
  accountId: string;
  intent: ListingReturnIntent;
  admission: ListingAdmission;
  /** Authority for this replacement of the original password registration document. */
  registrationReplacement?: true;
  /** Exact revision independently authorized for account-bound readback after document replacement. */
  readbackRevision?: number;
}>;

type Origin = Readonly<{ document: Document; pathname: string }>;

export type ListingReturnAdapter = {
  /** Return the fresh non-bearer attempt ID that completion will carry, or refuse navigation. */
  prepare: (intent: ListingReturnIntent, entry: 'login' | 'register', origin: Origin) => string | false;
  reconcile: (origin: Origin, signal: AbortSignal) => Promise<Completion | {
    status: 'pending' | 'expired' | 'wrong-flow' | 'interrupted' | 'unavailable';
  }>;
  /** Confirm current authority for this document and route. Return false whenever freshness is uncertain. */
  isCurrent: (completion: Completion, origin: Origin) => boolean;
  /** Signal when the current decision may have changed, including while foregrounded. */
  subscribe: (invalidate: () => void) => () => void;
  /**
   * Read-only text of this tab's own question after a reload in a two-tab conflict, when no admission can be
   * delivered. Display and copy only: it grants no authority and is never written.
   */
  conflictText?: {
    current: () => ListingConflictTextValue | undefined;
    subscribe: (listener: () => void) => () => void;
  };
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
  replacementRegistration?: { href: string; accountId?: string };
  launch?: {
    id: string;
    identity: string;
    intent: ListingReturnIntent;
    entry: 'login' | 'register';
    destination: string;
    lastPath: string;
    accountId?: string;
    retired: boolean;
    resumeAnonymousSelection?: boolean;
    current?: () => boolean;
    expiresAt?: number;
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
  const created: DocumentAttempts = {
    visits: new Map(),
    replacementRegistration: location.pathname === '/register' ? { href: location.href } : undefined,
  };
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

function lostAccount(accountId: string | undefined, observed: ReturnType<typeof binding>) {
  return accountId !== undefined && ((observed.hydrated && !observed.authenticated)
    || (observed.account !== null && observed.account !== accountId));
}

function canReadSelection(snapshot: Snapshot<'listing'>, intent: ListingReturnIntent, readbackRevision: number | undefined) {
  const { selection, revision } = intent;
  if (selectedListingQuestion(snapshot, selection)) return true;
  if (readbackRevision === undefined) return false;
  if (selection.kind === 'draft') return isRevision(selection.draftRevision) && selection.draftRevision < snapshot.draftRevision;
  // The selected turn still identifies the original question for readback. A
  // later protected duplicate independently disqualifies it for seller use.
  const original = listingQuestionSelectionText(snapshot, selection);
  return readbackRevision > revision && Boolean(original && snapshot.turns.some(turn =>
    turn.ordinal > selection.ordinal && turn.privateReply && turn.question.trim() === original.trim()));
}

const subscribeAbsent = () => () => undefined;

export function ListingReturnBoundary({ adapter, initialAdmission, initialProvider, children }: {
  adapter: ListingReturnAdapter;
  initialAdmission?: ListingAdmission;
  initialProvider?: ListingAdmissionProvider;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const authSearch = pathname === '/login' || pathname === '/register' ? searchParams?.toString() : undefined;
  const isAuthenticated = useAuthStore(auth => auth.isAuthenticated);
  const anonymousOwnerSettled = useAuthStore(settledAnonymousListingOwner);
  const [delivery, setDelivery] = useState<{ path: string; adapter: ListingReturnAdapter; admission: ListingAdmission } | null>(null);
  const providerView = useSyncExternalStore(initialProvider?.subscribe ?? subscribeAbsent,
    initialProvider?.snapshot ?? emptyListingAdmission, emptyListingAdmission);
  const conflictText = useSyncExternalStore(adapter.conflictText?.subscribe ?? subscribeAbsent,
    () => adapter.conflictText?.current(), () => undefined);
  // An installed admission provider owns initial admission exclusively.
  const admissionAtEntry = initialProvider ? providerView.admission : initialAdmission;
  useLayoutEffect(() => initialProvider?.observeRoute(pathname), [initialProvider, pathname]);
  const liveOrigin = useRef<object | null>(null);
  const restoreFence = useRef(initialProvider);
  useLayoutEffect(() => { restoreFence.current = initialProvider; }, [initialProvider]);
  useLayoutEffect(() => {
    liveOrigin.current = {};
    return () => { liveOrigin.current = null; };
  }, [adapter, initialProvider, pathname, router]);

  const initial = useMemo(() => {
    const initialAdmission = admissionAtEntry;
    if (!initialAdmission || initialAdmission.options.scope.destination !== pathname) return null;
    const navigateReturn = initialProvider?.navigateReturn;
    function trackLaunch(id: string, intent: ListingReturnIntent, entry: 'login' | 'register',
      receipt?: { current: () => boolean; expiresAt: number }) {
      const state = documentAttempts(adapter);
      if (!id || id === state.launch?.id || state.visits.has(id)) return false;
      state.launch = {
        id, identity: intentIdentity(intent), intent, entry, destination: pathname, lastPath: pathname,
        retired: false, ...receipt, authRoute: entry === 'register' ? 'register-expected' : 'login-expected',
      };
      return true;
    }
    return {
      ...initialAdmission,
      navigateReturn: navigateReturn ? (intent, entry) => {
        const origin = liveOrigin.current;
        if (!origin || document.visibilityState !== 'visible' || location.pathname !== pathname
          || !scopeMatches(intent.scope, initialAdmission.options.scope)) return false;
        return navigateReturn(initialAdmission, intent, entry, ({ attemptId, expiresAt }, current) => {
          if (liveOrigin.current !== origin || document.visibilityState !== 'visible' || location.pathname !== pathname) return;
          if (trackLaunch(attemptId, intent, entry, { current, expiresAt })) {
            router.push(`/${entry}?${new URLSearchParams({ redirect: pathname })}`);
          }
        });
      } : undefined,
      prepareReturn: navigateReturn !== undefined ? undefined : (intent, entry) => {
        if (document.visibilityState !== 'visible' || window.location.pathname !== pathname
          || !scopeMatches(intent.scope, initialAdmission.options.scope)) return false;
        try {
          const id = adapter.prepare(intent, entry, { document, pathname });
          return !!id && trackLaunch(id, intent, entry);
        } catch {
          return false;
        }
      },
      anonymousReturn: {
        selection() {
          if (navigateReturn !== undefined) return initialAdmission.anonymousReturn?.selection();
          const { launch } = documentAttempts(adapter);
          return launch?.resumeAnonymousSelection && !launch.accountId && scopeMatches(launch.intent.scope, initialAdmission.options.scope)
            ? launch.intent : undefined;
        },
        dismiss() {
          if (navigateReturn !== undefined) return initialAdmission.anonymousReturn?.dismiss();
          const { launch } = documentAttempts(adapter);
          if (launch?.resumeAnonymousSelection && scopeMatches(launch.intent.scope, initialAdmission.options.scope)) {
            launch.resumeAnonymousSelection = false;
          }
        },
        notStarted: () => navigateReturn !== undefined && (initialAdmission.anonymousReturn?.notStarted?.() ?? false),
        clearNotice() {
          if (navigateReturn !== undefined) initialAdmission.anonymousReturn?.clearNotice?.();
        },
      },
    } satisfies ListingAdmission;
  }, [adapter, admissionAtEntry, initialProvider, pathname, router]);

  const observeSignup = useMemo(() => (destination: string | null) => {
    const { launch } = documentAttempts(adapter);
    if (launch?.authRoute === 'login-open' && !launch.retired && launch.current?.() !== false && !launch.accountId
      && pathname === '/login' && location.pathname === '/login' && destination === launch.destination
      && document.visibilityState === 'visible' && exactAuthRedirect(destination)) {
      launch.authRoute = 'register-expected';
      stageListingPasswordSignupTransition(destination);
    }
  }, [adapter, pathname]);

  useLayoutEffect(() => {
    if (!pathname) return;
    const origin = { document, pathname };
    const state = documentAttempts(adapter);
    const { visits } = state;
    function observeRoute(traversed = false) {
      const path = location.pathname;
      if (traversed || state.replacementRegistration?.href !== location.href) state.replacementRegistration = undefined;
      const { launch } = state;
      if (launch?.current?.() === false) launch.retired = true;
      if (launch && !launch.retired) {
        const anonymous = !launch.accountId && !binding().authenticated;
        const backToLogin = launch.entry === 'login' && launch.authRoute === 'register-open' && launch.lastPath === '/register'
          && path === '/login' && exactAuthRedirect(launch.destination) && anonymous;
        if (path === launch.destination && ['/login', '/register'].includes(launch.lastPath) && anonymous) {
          launch.retired = true;
          launch.resumeAnonymousSelection = true;
        } else if ((traversed && (launch.lastPath !== launch.destination || path !== launch.destination) && !backToLogin)
          || (path !== launch.destination && !isAuthReturnRoute(path))) {
          launch.retired = true;
        } else if (path === '/register') {
          if (['register-expected', 'register-open'].includes(launch.authRoute) && exactAuthRedirect(launch.destination)) {
            launch.authRoute = 'register-open';
          } else launch.retired = true;
        } else if (path === '/login') {
          if (isAuthFailure()) launch.authRoute = 'closed';
          else if (!exactAuthRedirect(launch.destination)) launch.retired = true;
          else if (launch.authRoute === 'register-expected' && launch.entry === 'register') launch.retired = true;
          else if (launch.authRoute === 'login-expected') launch.authRoute = 'login-open';
          else if (launch.authRoute === 'register-open') launch.authRoute = launch.entry === 'login' ? 'login-open' : 'closed';
        } else if (path !== launch.destination || path !== launch.lastPath) {
          launch.authRoute = 'closed';
        }
        launch.lastPath = path;
      }
      const liveRegisterOpen = Boolean(
        launch && !launch.retired && launch.entry === 'login' && launch.authRoute === 'register-open'
          && path === '/register' && exactAuthRedirect(launch.destination),
      );
      const keepExpectedOnLogin = Boolean(
        launch && !launch.retired && launch.entry === 'login' && launch.authRoute === 'register-expected'
          && path === '/login' && exactAuthRedirect(launch.destination),
      );
      const replacementRegisterOpen = Boolean(
        !launch && !traversed && path === '/register' && state.replacementRegistration?.href === location.href,
      );
      syncListingPasswordSignupTransition({
        mode: liveRegisterOpen
          ? 'promote-open'
          : replacementRegisterOpen
            ? 'keep-open'
            : keepExpectedOnLogin
              ? 'keep-expected'
              : 'clear',
      });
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

    // A cached listing document retired on restoration delivers nothing while its replacement loads.
    const retiredForRestore = () => restoreFence.current?.requiresFreshDocument?.() === true;

    function reconcile(keepConfirmed = false, traversed = false) {
      if (!live) return;
      request?.abort();
      if (retiredForRestore()) return withdraw();
      observeRoute(traversed);
      const observed = binding();
      const { launch, replacementRegistration } = state;
      if (launch) {
        if (lostAccount(launch.accountId, observed)) launch.retired = true;
        if (!launch.retired && observed.account) launch.accountId ??= observed.account;
      }
      if (replacementRegistration) {
        if (lostAccount(replacementRegistration.accountId, observed)) state.replacementRegistration = undefined;
        else if (observed.account) replacementRegistration.accountId ??= observed.account;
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
        if (!live || suspended || retiredForRestore() || !observed.hydrated || !observed.account
          || document.visibilityState !== 'visible' || location.pathname !== pathname
          || (pathname !== destination && location.href !== href)
          || !now.hydrated || now.account !== observed.account || now.owner !== observed.owner
          || (['verified-email-sign-in', 'password', 'password-2fa'].includes(completion.method)
            && (!observed.verified || !now.verified))) return false;
        try {
          const cutoff = state.launch?.expiresAt;
          const { authorizationTime } = completion.admission.options;
          if (cutoff !== undefined) {
            const now = authorizationTime?.();
            if (now === undefined || !Number.isSafeInteger(now) || now >= cutoff) return false;
          }
          return adapter.isCurrent(completion, origin);
        } catch {
          return false;
        }
      }

      async function resolve() {
        const result = await adapter.reconcile(origin, controller.signal);
        if (controller.signal.aborted || result.status !== 'completed') return false;
        const { id, method, intent, accountId, admission, readbackRevision, registrationReplacement } = result;
        const { scope, selection, revision } = intent;
        const { destination } = scope;
        const { launch } = state;
        const canResumeRegistration = pathname === '/register' && exactAuthRedirect(destination)
          && (launch ? launch.authRoute === 'register-open'
            : registrationReplacement === true && method === 'verified-email-sign-in' && state.replacementRegistration?.href === href);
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
          || (pathname !== destination && !isAuthLanding(pathname) && !canResumeRegistration)) return false;
        if (selection.kind !== 'turn' && selection.kind !== 'draft') return false;

        const intentKey = intentIdentity(intent);
        if (launch && (launch.retired || launch.current?.() === false || launch.identity !== intentKey || launch.id !== id)) return false;
        const identity = JSON.stringify([method, accountId, intentKey, readbackRevision]);
        const existing = visits.get(id);
        if (existing && (existing.identity !== identity || existing.retired || pathname !== destination)) return false;
        const visit = existing ?? { identity, scope, path: pathname, destination, accountId, revision: readbackRevision ?? revision,
          landed: false, retired: false, dismissed: false };
        const authorized = () => !visit.retired && state.launch === launch && !launch?.retired
          && launch?.current?.() !== false && current(result, destination);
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
          || (!visit.landed && !canReadSelection(read.snapshot, intent, readbackRevision))
          || controller.signal.aborted) return false;
        if (!authorized() || controller.signal.aborted) return false;

        visits.set(id, visit);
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
          ...admission, options, prepareReturn: undefined, navigateReturn: undefined, anonymousReturn: undefined,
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
    const show = () => {
      if (retiredForRestore()) {
        suspended = true;
        request?.abort();
        flushSync(withdraw);
        return;
      }
      suspended = false;
      reconcile();
    };
    const focus = (event: FocusEvent) => { if (event.eventPhase === Event.AT_TARGET) reconcile(true); };
    const pop = () => reconcile(true, true);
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
      observeRoute();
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

  // An account-bound recovery fences the start admission. Canceling auth while
  // still anonymous leaves the start admission subject to its own authorization.
  const attemptsForDocument = typeof document === 'undefined' ? undefined : attempts.get(document)?.get(adapter);
  const launch = attemptsForDocument?.launch;
  const withholdInitial = initial && (
    (launch && (isAuthenticated || launch.accountId) && scopeMatches(initial.options.scope, launch.intent.scope))
    || (attemptsForDocument && [...attemptsForDocument.visits.values()].some(visit => scopeMatches(initial.options.scope, visit.scope)))
  );
  const admission = delivery?.path === pathname && delivery.adapter === adapter ? delivery.admission : withholdInitial ? null : initial;
  return <ListingSignupNavigation.Provider value={observeSignup}>
    <ListingAdmissionInput.Provider value={initialProvider && !admission && (anonymousOwnerSettled || initialProvider.canUseOrdinary)
      ? { canUseOrdinary: initialProvider.canUseOrdinary,
        canEdit: resource => anonymousOwnerSettled && initialProvider.canEdit(resource), edit: initialProvider.edit,
        observeResource: initialProvider.observeResource, entry: anonymousOwnerSettled ? providerView.entry : undefined,
        returnHold: anonymousOwnerSettled ? providerView.returnHold : undefined,
        entryCurrent: initialProvider.entryCurrent } : null}>
      <ListingAdmissionResourceOwner.Provider value={initialProvider?.bindResource}>
        <ListingContinuity.Provider value={admission}>
          <ListingConflictText.Provider value={admission || !conflictText || conflictText.destination !== pathname ? undefined
            : conflictText}>{children}</ListingConflictText.Provider>
        </ListingContinuity.Provider>
      </ListingAdmissionResourceOwner.Provider>
    </ListingAdmissionInput.Provider>
  </ListingSignupNavigation.Provider>;
}
