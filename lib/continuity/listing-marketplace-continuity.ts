'use client';

import { currentSessionRefresh } from '@/api/client';
import type { ListingReturnAdapter } from '@/components/ListingReturnBoundary';
import {
  accessTokenSessionClaims,
  authSessionOwner,
  authSessionOwnerSignalAvailable,
  installAuthSessionOwnerSignals,
  subscribeAuthSessionOwner,
} from '@/lib/auth-session-owner';
import { validateListingRedirect } from '@/lib/redirect';
import { authSessionIdentity, useAuthStore } from '@/store/auth';
import { openCheckpoint, readRestoreCredential, scopeMatches } from './checkpoint';
import type { ListingAdmission, ListingReturnIntent, ListingScope } from './listing';
import type { ListingAdmissionProvider } from './listing-admission';
import { LISTING_TAB_FENCE, readListingDiscovery } from './listing-admission-discovery';
import { canonicalUUID, httpsOrigin, validListingReturnOperation } from './listing-admission-http';
import { createMarketplaceListingDocumentOwner, type ListingDocumentDecision } from './listing-document-owner';
import {
  DEFAULT_LISTING_CLOCK_BOUNDS,
  exactListingAuthRedirect,
  isListingContinuityEnabled,
  isListingFlowRevoked,
  isListingPasswordReturnEnabled,
  readListingContinuityDeployment,
  revokeListingTabContinuity,
  type ListingContinuityDeployment,
} from './listing-password-auth';
import {
  abandonListingCheckpointDelivery,
  abandonListingVisitBootstrap,
  advanceListingBoundCheckpoint,
  requestListingPasswordHandoff,
  requestListingPasswordRestore,
  resolveListingReturnNavigation,
  type ListingBoundGrant,
  type ListingPasswordMethod,
  type ListingPasswordSelection,
} from './listing-password-http';
import { loadListingReturnJournal } from './listing-return-journal';
import { createListingServerClock } from './listing-server-clock';

export type MarketplaceListingContinuity = Readonly<{
  admissionProvider: ListingAdmissionProvider;
  returnAdapter: ListingReturnAdapter;
  dispose: () => void;
}>;

export type MarketplaceListingContinuityOptions = Readonly<{
  deployment?: ListingContinuityDeployment;
  originDocument?: Document;
}>;

type Completion = Extract<Awaited<ReturnType<ListingReturnAdapter['reconcile']>>, { status: 'completed' }>;

type ActiveBoundSession = {
  attemptId: string;
  accountId: string;
  authOwner: number;
  credential: string;
  scope: ListingScope;
  grant: ListingBoundGrant;
  key: Uint8Array;
  admission: ListingAdmission;
  fenceRaw: string;
  journalRaw: string;
  lastRevision: number;
};

const DISABLED_DEPLOYMENT: ListingContinuityDeployment = Object.freeze({
  marketplaceOrigin: '',
  apiOrigin: '',
  clock: DEFAULT_LISTING_CLOCK_BOUNDS,
});

const continuities = new WeakMap<Document, MarketplaceListingContinuity>();

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function isAuthLandingPath(pathname: string): boolean {
  return pathname === '/listings' || pathname === '/dashboard';
}

function isForbiddenReconcileRoute(pathname: string): boolean {
  const normalized = pathname.replace(/\/$/, '');
  return normalized === '/support/mailbox-account'
    || normalized === '/auth/verify-email'
    || normalized === '/auth/verify'
    || /^\/auth\/oauth\/[^/]+\/callback$/.test(pathname);
}

export function peekMarketplaceListingContinuity(document: Document): MarketplaceListingContinuity | undefined {
  return continuities.get(document);
}

export function getMarketplaceListingContinuity(document: Document): MarketplaceListingContinuity | undefined {
  if (!isListingContinuityEnabled()) return;
  const existing = continuities.get(document);
  if (existing) return existing;
  const created = createMarketplaceListingContinuity(document);
  continuities.set(document, created);
  return created;
}

export function createMarketplaceListingContinuity(
  document: Document,
  options?: MarketplaceListingContinuityOptions,
): MarketplaceListingContinuity {
  if (!options) {
    const existing = continuities.get(document);
    if (existing) return existing;
  }

  const win = document.defaultView;
  const expectedOriginDocument = options?.originDocument ?? document;
  const deployment = options?.deployment ?? readListingContinuityDeployment() ?? DISABLED_DEPLOYMENT;
  const clock = createListingServerClock(deployment.clock, () => ({
    monotonic: win!.performance.now(),
    wall: (win!.Date ?? Date).now(),
  }));
  const capable = Boolean(
    win && clock.valid && httpsOrigin(deployment.marketplaceOrigin) && httpsOrigin(deployment.apiOrigin)
      && typeof win.fetch === 'function' && typeof win.performance?.now === 'function',
  );
  const fetcher: typeof fetch = (input, init) => win!.fetch(input, init);

  const ownerListeners = new Set<() => void>();
  const adapterListeners = new Set<() => void>();
  const revokedFlows = new Set<string>();
  const revokedVisits = new Set<string>();
  const confirmedReceipts = new Set<string>();
  const documentEntryReadback = new Map<string, { readbackRevision: number | undefined; floor: number }>();

  let activeBound: ActiveBoundSession | undefined;
  let activeRequest: AbortController | undefined;
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let replacementRegistrationHref = win?.location.pathname === '/register' ? win.location.href : undefined;
  let registerRefreshEpoch = 0;
  let handledRegisterRefreshEpoch = 0;
  let crossTabSessionEpoch = 0;
  let handledCrossTabSessionEpoch = 0;

  const initialAuth = useAuthStore.getState();
  let lastAuthenticatedAccount = initialAuth.isAuthenticated ? authSessionIdentity(initialAuth) : null;

  const notifyOwner = () => ownerListeners.forEach(listener => listener());
  const notifyAdapter = () => adapterListeners.forEach(listener => listener());
  const notifyAll = () => { notifyOwner(); notifyAdapter(); };

  function withdrawBound() {
    clearTimeout(expiryTimer);
    expiryTimer = undefined;
    activeRequest?.abort();
    activeRequest = undefined;
    if (activeBound) {
      activeBound.key.fill(0);
      activeBound = undefined;
    }
  }

  function scopeIsRevoked(scope: Pick<ListingScope, 'flowId' | 'visitId'>): boolean {
    return revokedFlows.has(scope.flowId) || revokedVisits.has(scope.visitId)
      || (win ? isListingFlowRevoked(win.sessionStorage, scope) : true);
  }

  function observeRevocation() {
    if (activeBound) {
      revokedFlows.add(activeBound.scope.flowId);
      revokedVisits.add(activeBound.scope.visitId);
    }
    withdrawBound();
    clock.invalidate();
    confirmedReceipts.clear();
    documentEntryReadback.clear();
    replacementRegistrationHref = undefined;
    if (win) {
      try {
        const discovery = readListingDiscovery(win.sessionStorage.getItem(LISTING_TAB_FENCE));
        if (discovery) {
          revokedFlows.add(discovery.scope.flowId);
          revokedVisits.add(discovery.scope.visitId);
        }
      } catch { /* In-memory revocation stays active. */ }
      revokeListingTabContinuity(win.sessionStorage);
    }
    notifyAll();
  }

  function scheduleBoundExpiry(cutoff: number) {
    clearTimeout(expiryTimer);
    expiryTimer = undefined;
    if (!capable || disposed) return;
    const delay = clock.upperCutoffDelay(cutoff);
    if (delay <= 0) {
      withdrawBound();
      notifyAdapter();
      return;
    }
    expiryTimer = setTimeout(() => {
      expiryTimer = undefined;
      const now = clock.now();
      if (!activeBound || disposed || now === undefined || now >= activeBound.grant.expiresAt || clock.remaining() <= 0) {
        withdrawBound();
        notifyAdapter();
        return;
      }
      scheduleBoundExpiry(activeBound.grant.expiresAt);
    }, delay);
  }

  function decideDocumentAuthority(request: ListingDocumentDecision): 'active' | 'revoked' | undefined {
    if (disposed || !capable || !isListingContinuityEnabled() || !win) return;
    if (!canonicalUUID.test(request.listingId) || !request.destination || /[?#]/.test(request.destination)
      || validateListingRedirect(request.destination) !== request.destination) return;
    if ('scope' in request) {
      if (scopeIsRevoked(request.scope)) return 'revoked';
      if (request.scope.kind !== 'listing' || request.scope.generation !== '1') return;
    } else {
      try {
        const discovery = readListingDiscovery(win.sessionStorage.getItem(LISTING_TAB_FENCE));
        if (discovery && scopeIsRevoked(discovery.scope)) return 'revoked';
      } catch {
        return;
      }
    }
    if (request.action === 'current'
      && (request.grant.status !== 'active' || request.grant.accountId !== null
        || request.grant.sessionGeneration !== request.scope.generation)) return;
    if (request.action === 'prepare' && (!isListingPasswordReturnEnabled() || !validListingReturnOperation(request.operation))) return;
    if (request.action === 'cancel' && !validListingReturnOperation(request.operation)) return;
    return 'active';
  }

  const admissionProvider = createMarketplaceListingDocumentOwner(document, {
    deployment,
    decide: decideDocumentAuthority,
    async resolveNavigation(request, signal) {
      if (disposed || !capable || !isListingContinuityEnabled() || !win) return;
      if (scopeIsRevoked(request.scope)) return 'denied';
      try {
        const discovery = readListingDiscovery(win.sessionStorage.getItem(LISTING_TAB_FENCE));
        if (!discovery || !scopeMatches(discovery.scope, request.scope)) return;
        const credential = readRestoreCredential(win.sessionStorage, request.scope);
        if (credential.status !== 'found') return;
        return await resolveListingReturnNavigation(
          fetcher, deployment.apiOrigin, request.operation, discovery, credential.credential, signal,
        );
      } catch {
        return;
      }
    },
    async abandon(_origin, selector) {
      if (capable) await abandonListingCheckpointDelivery(fetcher, deployment.apiOrigin, selector);
    },
    async abandonBootstrap() {
      if (capable) await abandonListingVisitBootstrap(fetcher, deployment.apiOrigin);
    },
    subscribe(invalidate) {
      ownerListeners.add(invalidate);
      return () => { ownerListeners.delete(invalidate); };
    },
  });

  function boundSessionStillCurrent(session: ActiveBoundSession): boolean {
    if (disposed || !capable || !isListingPasswordReturnEnabled() || !win || win.document !== document
      || document.visibilityState !== 'visible' || win.location.origin !== deployment.marketplaceOrigin
      || admissionProvider.requiresFreshDocument?.() === true || !authSessionOwnerSignalAvailable()
      || authSessionOwner() !== session.authOwner || scopeIsRevoked(session.scope)) return false;

    const auth = useAuthStore.getState();
    if (!auth.hydrated || auth.isLoading || !auth.isAuthenticated || auth.pendingTwoFactor
      || authSessionIdentity(auth) !== session.accountId || !auth.user?.email_verified_at || !auth.token) return false;
    const tokenClaims = accessTokenSessionClaims(auth.token);
    if (tokenClaims?.sub !== undefined && tokenClaims.sub !== session.accountId) return false;

    const now = clock.now();
    if (now === undefined || now < session.grant.startedAt || now >= session.grant.expiresAt) return false;

    try {
      if (win.sessionStorage.getItem(LISTING_TAB_FENCE) !== session.fenceRaw) return false;
      const discovery = readListingDiscovery(session.fenceRaw);
      if (!discovery || !scopeMatches(discovery.scope, session.scope)) return false;
      const loaded = loadListingReturnJournal(win.sessionStorage, discovery, true);
      if (loaded.status !== 'found' || loaded.raw !== session.journalRaw || loaded.record.phase !== 'prepared'
        || loaded.record.receipt.attemptId !== session.attemptId) return false;
      const credential = readRestoreCredential(win.sessionStorage, session.scope);
      return credential.status === 'found' && credential.credential === session.credential;
    } catch {
      return false;
    }
  }

  function ensureBoundAdmission(
    selection: ListingPasswordSelection,
    scope: ListingScope,
    credential: string,
    accountId: string,
    owner: number,
    grant: ListingBoundGrant,
    key: Uint8Array,
    fenceRaw: string,
    journalRaw: string,
    initialRevision: number,
  ): ListingAdmission {
    if (activeBound && activeBound.attemptId === selection.attemptId && activeBound.accountId === accountId
      && activeBound.authOwner === owner && activeBound.credential === credential
      && scopeMatches(activeBound.scope, scope) && sameBytes(activeBound.key, key)) {
      key.fill(0);
      const mergedGrant: ListingBoundGrant = Object.freeze({
        ...grant,
        expiresAt: Math.min(activeBound.grant.expiresAt, grant.expiresAt),
        minimumRevision: Math.max(activeBound.grant.minimumRevision, grant.minimumRevision),
      });
      activeBound.grant = mergedGrant;
      activeBound.fenceRaw = fenceRaw;
      activeBound.journalRaw = journalRaw;
      activeBound.lastRevision = Math.max(activeBound.lastRevision, initialRevision);
      scheduleBoundExpiry(mergedGrant.expiresAt);
      return activeBound.admission;
    }

    if (activeBound) {
      activeBound.key.fill(0);
      activeBound = undefined;
    }

    const sessionKey = new Uint8Array(key);
    key.fill(0);
    const slotName = `ai-market:continuity:${scope.flowId}`;
    const session: ActiveBoundSession = {
      attemptId: selection.attemptId,
      accountId,
      authOwner: owner,
      credential,
      scope,
      grant,
      key: sessionKey,
      fenceRaw,
      journalRaw,
      lastRevision: initialRevision,
      admission: null as unknown as ListingAdmission,
    };

    const storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = {
      getItem: name => win!.sessionStorage.getItem(name),
      removeItem: name => win!.sessionStorage.removeItem(name),
      setItem(name, value) {
        win!.sessionStorage.setItem(name, value);
        if (name !== slotName) return;
        queueMicrotask(() => {
          if (activeBound !== session || !boundSessionStillCurrent(session)) return;
          const token = useAuthStore.getState().token;
          if (!token) return;
          const probe = openCheckpoint({
            scope,
            storage: win!.sessionStorage,
            authorization: () => session.grant,
            authorizationTime: () => clock.now(),
          }, 'restore', credential, session.key);
          if (probe.status !== 'ready') return;
          let nextRevision: number | undefined;
          try {
            const read = probe.checkpoint.read();
            if (read.status === 'active' && read.snapshot.kind === 'listing' && read.snapshot.accountId === accountId) {
              nextRevision = read.snapshot.revision;
            }
          } finally {
            probe.checkpoint.release();
          }
          if (nextRevision !== undefined && nextRevision > session.lastRevision) {
            const previousRevision = session.lastRevision;
            session.lastRevision = nextRevision;
            session.grant = Object.freeze({
              ...session.grant,
              minimumRevision: Math.max(session.grant.minimumRevision, nextRevision),
            });
            void advanceListingBoundCheckpoint(
              fetcher, deployment.apiOrigin, selection, credential, previousRevision, nextRevision, token,
            );
          }
        });
      },
    };

    const admission: ListingAdmission = {
      operation: 'restore',
      authOwner: owner,
      credential,
      key: sessionKey,
      managedStream: true,
      options: {
        scope,
        storage,
        now: () => clock.now() ?? session.grant.expiresAt,
        authorizationTime() {
          if (activeBound !== session || !boundSessionStillCurrent(session)) return;
          const now = clock.now();
          return now !== undefined && now >= session.grant.startedAt && now < session.grant.expiresAt ? now : undefined;
        },
        authorization(checkedScope, checkedCredential) {
          if (activeBound !== session || checkedCredential !== credential || !scopeMatches(checkedScope, scope)
            || !boundSessionStillCurrent(session)) {
            return { status: 'unavailable' };
          }
          return session.grant;
        },
      },
      async streamQuestion(_question, _locale, signal) {
        if (activeBound !== session || signal.aborted || !boundSessionStillCurrent(session)) {
          throw new Error('Listing Q&A unavailable');
        }
        return { interrupted: true };
      },
    };

    session.admission = admission;
    activeBound = session;
    scheduleBoundExpiry(grant.expiresAt);
    return admission;
  }

  function refreshAuthFromCrossTab(onMatchingRegister: boolean, action: 'hydrate' | 'refresh') {
    if (currentSessionRefresh()) return;
    if (onMatchingRegister) {
      if (handledRegisterRefreshEpoch >= registerRefreshEpoch) return;
      handledRegisterRefreshEpoch = registerRefreshEpoch;
      handledCrossTabSessionEpoch = crossTabSessionEpoch;
    } else {
      if (handledCrossTabSessionEpoch >= crossTabSessionEpoch) return;
      handledCrossTabSessionEpoch = crossTabSessionEpoch;
    }
    const store = useAuthStore.getState();
    void (action === 'hydrate' ? store.hydrate() : store.refreshAuth()).catch(() => undefined);
  }

  const returnAdapter: ListingReturnAdapter = {
    prepare() {
      // HTTP return preparation runs exclusively through the document owner's async navigateReturn.
      return false;
    },
    async reconcile(origin, signal) {
      if (signal.aborted || disposed || !capable || !isListingPasswordReturnEnabled() || !win
        || origin.document !== expectedOriginDocument || win.document !== document
        || document.visibilityState !== 'visible' || win.location.origin !== deployment.marketplaceOrigin
        || win.location.pathname !== origin.pathname || admissionProvider.requiresFreshDocument?.() === true
        || !authSessionOwnerSignalAvailable() || isForbiddenReconcileRoute(origin.pathname)) {
        return { status: 'unavailable' };
      }

      if (replacementRegistrationHref && win.location.href !== replacementRegistrationHref) {
        replacementRegistrationHref = undefined;
      }

      let fenceRaw: string | null;
      try {
        fenceRaw = win.sessionStorage.getItem(LISTING_TAB_FENCE);
      } catch {
        return { status: 'unavailable' };
      }
      const discovery = readListingDiscovery(fenceRaw);
      if (!fenceRaw || !discovery || scopeIsRevoked(discovery.scope)) return { status: 'unavailable' };

      const loaded = loadListingReturnJournal(win.sessionStorage, discovery, true);
      if (loaded.status === 'found' && loaded.record.phase === 'canceled') return { status: 'interrupted' };
      if (loaded.status !== 'found' || loaded.record.phase !== 'prepared'
        || !scopeMatches(loaded.record.scope, discovery.scope)) return { status: 'unavailable' };

      const journal = loaded.record;
      const { destination } = journal.scope;
      if (!destination || /[?#]/.test(destination) || validateListingRedirect(destination) !== destination) {
        return { status: 'unavailable' };
      }

      const credentialRead = readRestoreCredential(win.sessionStorage, journal.scope);
      if (credentialRead.status !== 'found') return { status: 'unavailable' };
      const credential = credentialRead.credential;

      const onDestination = origin.pathname === destination;
      const onLanding = isAuthLandingPath(origin.pathname);
      const onMatchingRegister = origin.pathname === '/register' && exactListingAuthRedirect(win.location, destination);
      const onMatchingLogin = origin.pathname === '/login' && exactListingAuthRedirect(win.location, destination);
      if (!onDestination && !onLanding && !onMatchingRegister) {
        if (onMatchingLogin) {
          const loginAuth = useAuthStore.getState();
          if (loginAuth.hydrated && !loginAuth.isLoading && !loginAuth.pendingTwoFactor && !loginAuth.isAuthenticated) {
            refreshAuthFromCrossTab(false, 'hydrate');
          }
          return { status: 'pending' };
        }
        return origin.pathname === '/login' ? { status: 'pending' } : { status: 'wrong-flow' };
      }

      const auth = useAuthStore.getState();
      if (!auth.hydrated || auth.isLoading || auth.pendingTwoFactor) return { status: 'pending' };
      if (!auth.isAuthenticated || !auth.token || !auth.user?.id) {
        refreshAuthFromCrossTab(onMatchingRegister, 'hydrate');
        return { status: 'pending' };
      }

      const accountId = authSessionIdentity(auth);
      const tokenClaims = accessTokenSessionClaims(auth.token);
      if (!accountId || !canonicalUUID.test(accountId) || (tokenClaims?.sub !== undefined && tokenClaims.sub !== accountId)) {
        return { status: 'unavailable' };
      }

      if (!auth.user.email_verified_at) {
        refreshAuthFromCrossTab(onMatchingRegister, 'refresh');
        return { status: 'pending' };
      }

      const observedOwner = authSessionOwner();
      const observedToken = auth.token;
      const observedHref = win.location.href;
      const requestController = new AbortController();
      activeRequest?.abort();
      activeRequest = requestController;
      const combinedSignal = AbortSignal.any([signal, requestController.signal]);

      const stillSameContext = () => {
        if (combinedSignal.aborted || activeRequest !== requestController || disposed || !capable
          || !isListingPasswordReturnEnabled() || origin.document !== expectedOriginDocument
          || win.document !== document || document.visibilityState !== 'visible'
          || win.location.origin !== deployment.marketplaceOrigin || win.location.pathname !== origin.pathname
          || (!onDestination && win.location.href !== observedHref)
          || admissionProvider.requiresFreshDocument?.() === true
          || !authSessionOwnerSignalAvailable() || authSessionOwner() !== observedOwner
          || scopeIsRevoked(journal.scope)) return false;
        const nowAuth = useAuthStore.getState();
        return nowAuth.hydrated && !nowAuth.isLoading && nowAuth.isAuthenticated && !nowAuth.pendingTwoFactor
          && authSessionIdentity(nowAuth) === accountId && Boolean(nowAuth.user?.email_verified_at);
      };

      try {
        const selection: ListingPasswordSelection = {
          flowId: journal.scope.flowId,
          listingId: journal.scope.resourceId,
          destination,
          attemptId: journal.receipt.attemptId,
        };
        const receiptKey = JSON.stringify([selection.attemptId, accountId]);
        const handoffAction = confirmedReceipts.has(receiptKey) ? 'reconcile' : 'handoff';
        const acceptHandoffClock = clock.begin();
        if (!acceptHandoffClock) return { status: 'unavailable' };

        const handoff = await requestListingPasswordHandoff(
          fetcher, deployment.apiOrigin, handoffAction, selection, credential, observedToken, combinedSignal,
        );
        if (!stillSameContext()) return { status: 'unavailable' };
        if (handoff.status !== 'completed') {
          if (handoff.serverTime !== undefined) acceptHandoffClock(handoff.serverTime);
          return { status: handoff.status };
        }
        if (!acceptHandoffClock(handoff.serverTime)) return { status: 'unavailable' };
        if (handoff.accountId !== accountId) return { status: 'wrong-flow' };
        if (handoff.attemptId !== selection.attemptId || handoff.checkpointRevision !== journal.operation.revision) {
          return { status: 'unavailable' };
        }
        confirmedReceipts.add(receiptKey);

        const acceptRestoreClock = clock.begin();
        if (!acceptRestoreClock) return { status: 'unavailable' };
        const restored = await requestListingPasswordRestore(
          fetcher, deployment.apiOrigin, selection, discovery, credential, accountId, handoff.checkpointRevision,
          useAuthStore.getState().token ?? observedToken, combinedSignal,
        );
        if (!restored) return { status: 'unavailable' };
        if (!stillSameContext() || !acceptRestoreClock(restored.serverTime)) {
          restored.key.fill(0);
          return { status: 'unavailable' };
        }

        const probe = openCheckpoint({
          scope: journal.scope,
          storage: win.sessionStorage,
          authorization: () => restored.grant,
          authorizationTime: () => clock.now(),
        }, 'restore', credential, restored.key);
        if (probe.status !== 'ready') {
          restored.key.fill(0);
          return { status: probe.status === 'expired' ? 'expired' : 'unavailable' };
        }
        const checked = probe.checkpoint.read();
        probe.checkpoint.release();
        if (checked.status !== 'active' || checked.snapshot.kind !== 'listing' || !stillSameContext()) {
          restored.key.fill(0);
          return { status: 'unavailable' };
        }

        let readbackRevision: number | undefined;
        const entryState = documentEntryReadback.get(receiptKey);
        if (checked.snapshot.accountId === null) {
          if ((entryState !== undefined && entryState.readbackRevision !== undefined)
            || checked.snapshot.revision !== journal.operation.revision
            || (restored.readbackRevision !== undefined && restored.readbackRevision !== journal.operation.revision)) {
            restored.key.fill(0);
            return { status: 'unavailable' };
          }
          documentEntryReadback.set(receiptKey, { readbackRevision: undefined, floor: checked.snapshot.revision });
        } else if (checked.snapshot.accountId === accountId) {
          if (!onDestination || checked.snapshot.revision <= journal.operation.revision
            || checked.snapshot.revision < restored.grant.minimumRevision
            || (entryState !== undefined && checked.snapshot.revision < entryState.floor)
            || (restored.readbackRevision !== undefined && checked.snapshot.revision < restored.readbackRevision)) {
            restored.key.fill(0);
            return { status: 'unavailable' };
          }
          if (entryState) {
            readbackRevision = entryState.readbackRevision;
            entryState.floor = checked.snapshot.revision;
          } else {
            const approvedRevision = restored.readbackRevision ?? restored.grant.minimumRevision;
            if (approvedRevision <= journal.operation.revision || checked.snapshot.revision !== approvedRevision) {
              restored.key.fill(0);
              return { status: 'unavailable' };
            }
            readbackRevision = approvedRevision;
            documentEntryReadback.set(receiptKey, { readbackRevision, floor: checked.snapshot.revision });
          }
        } else {
          restored.key.fill(0);
          return { status: 'wrong-flow' };
        }

        const admission = ensureBoundAdmission(
          selection, journal.scope, credential, accountId, observedOwner,
          restored.grant, restored.key, fenceRaw, loaded.raw, checked.snapshot.revision,
        );
        const intent: ListingReturnIntent = {
          scope: journal.scope,
          revision: journal.operation.revision,
          selection: journal.operation.selection,
        };
        const method: ListingPasswordMethod = handoff.method;
        const isRegistrationReplacement = Boolean(
          onMatchingRegister && replacementRegistrationHref === observedHref
            && method === 'verified-email-sign-in' && handoff.registrationReplacement === true,
        );

        return {
          status: 'completed',
          id: selection.attemptId,
          method,
          accountId,
          intent,
          admission,
          ...(isRegistrationReplacement && { registrationReplacement: true as const }),
          ...(readbackRevision !== undefined && { readbackRevision }),
        } satisfies Completion;
      } finally {
        if (activeRequest === requestController) activeRequest = undefined;
      }
    },
    isCurrent(completion, origin) {
      if (!activeBound || completion.admission !== activeBound.admission
        || completion.id !== activeBound.attemptId || completion.accountId !== activeBound.accountId
        || !win || origin.document !== expectedOriginDocument || win.location.pathname !== origin.pathname
        || isForbiddenReconcileRoute(origin.pathname)) return false;
      const { destination } = completion.intent.scope;
      const allowedRoute = origin.pathname === destination || isAuthLandingPath(origin.pathname)
        || (origin.pathname === '/register' && exactListingAuthRedirect(win.location, destination));
      return allowedRoute && boundSessionStillCurrent(activeBound);
    },
    subscribe(invalidate) {
      adapterListeners.add(invalidate);
      return () => { adapterListeners.delete(invalidate); };
    },
  };

  const stopSignals = installAuthSessionOwnerSignals(notifyAll);
  const stopOwner = subscribeAuthSessionOwner((change, attempt) => {
    if (disposed) return;
    if (change === 'restore') {
      replacementRegistrationHref = undefined;
      withdrawBound();
      clock.invalidate();
    } else if (!attempt) {
      registerRefreshEpoch += 1;
      crossTabSessionEpoch += 1;
    }
    notifyAdapter();
  });
  const stopAuth = useAuthStore.subscribe(state => {
    if (disposed) return;
    const nextAccount = state.isAuthenticated ? authSessionIdentity(state) : null;
    const lostSession = lastAuthenticatedAccount !== null && state.hydrated && !state.isLoading && !state.isAuthenticated;
    const switchedAccount = lastAuthenticatedAccount !== null && nextAccount !== null && nextAccount !== lastAuthenticatedAccount;
    if (lostSession || switchedAccount) {
      lastAuthenticatedAccount = lostSession ? null : nextAccount;
      observeRevocation();
      return;
    }
    if (nextAccount !== null) lastAuthenticatedAccount = nextAccount;
    if (activeBound && !boundSessionStillCurrent(activeBound)) {
      withdrawBound();
      notifyAdapter();
    }
  });

  const onVisibilityChange = () => {
    if (disposed) return;
    if (document.visibilityState !== 'visible') {
      withdrawBound();
      clock.invalidate();
      notifyAdapter();
    } else {
      registerRefreshEpoch += 1;
      notifyAdapter();
    }
  };
  const onFocus = (event: Event) => {
    if (disposed || event.target !== win) return;
    registerRefreshEpoch += 1;
    if (replacementRegistrationHref && win?.location.href !== replacementRegistrationHref) {
      replacementRegistrationHref = undefined;
    }
  };
  const onPopState = () => { replacementRegistrationHref = undefined; };
  const onPageHide = () => {
    withdrawBound();
    clock.invalidate();
    notifyAdapter();
  };
  const onPageShow = (event: PageTransitionEvent) => {
    if (event.persisted) {
      replacementRegistrationHref = undefined;
      withdrawBound();
      clock.invalidate();
      notifyAll();
    }
  };

  document.addEventListener('visibilitychange', onVisibilityChange, true);
  win?.addEventListener('focus', onFocus, true);
  win?.addEventListener('popstate', onPopState, true);
  win?.addEventListener('pagehide', onPageHide, true);
  win?.addEventListener('pageshow', onPageShow, true);

  function dispose() {
    if (disposed) return;
    disposed = true;
    replacementRegistrationHref = undefined;
    withdrawBound();
    clock.invalidate();
    admissionProvider.dispose();
    stopAuth();
    stopOwner();
    stopSignals();
    document.removeEventListener('visibilitychange', onVisibilityChange, true);
    win?.removeEventListener('focus', onFocus, true);
    win?.removeEventListener('popstate', onPopState, true);
    win?.removeEventListener('pagehide', onPageHide, true);
    win?.removeEventListener('pageshow', onPageShow, true);
    notifyAll();
  }

  const created: MarketplaceListingContinuity = Object.freeze({ admissionProvider, returnAdapter, dispose });
  if (!options) continuities.set(document, created);
  return created;
}
