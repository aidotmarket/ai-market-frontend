'use client';

import { createContext } from 'react';
import { authSessionOwner, subscribeAuthSessionOwner } from '@/lib/auth-session-owner';
import { LISTING_UUID } from '@/lib/listing-http-status';
import { validateListingRedirect } from '@/lib/redirect';
import { useAuthStore } from '@/store/auth';
import { clearRetiredCheckpoint, openCheckpoint, scopeMatches } from './checkpoint';
import type { ListingAdmission } from './listing';
import { bootstrapListingVisit, canonicalUUID, deliverListingCheckpoint, httpsOrigin,
  type ListingAdmissionSelector, type ListingInitialGrant } from './listing-admission-http';

type Resource = Pick<ListingAdmissionSelector, 'listingId' | 'destination'>;
type Origin = Resource & Readonly<{ document: Document; authOwner: number }>;
type Stream = ListingAdmission['streamQuestion'];
type RetiredGrant = Pick<ListingInitialGrant, 'scope' | 'credential' | 'startedAt' | 'sessionGeneration' | 'accountId'>
  & { status: 'revoked' | 'expired' };

export type ListingAdmissionDependencies = {
  /** Exact origins supplied by trusted deployment configuration. */
  deployment: Readonly<{ marketplaceOrigin: string; apiOrigin: string }>;
  /** Conservative server epoch time, advanced by a trusted monotonic clock. Uncertainty returns undefined. */
  now: () => number | undefined;
  /** Current anonymous document/resource authority, including admission eligibility after replacement. */
  canStart: (origin: Origin) => boolean;
  /** Independently check the exact grant, current resource, visit and document. Report unavailable on uncertainty. */
  revalidate: (origin: Origin, grant: ListingInitialGrant, signal: AbortSignal) => Promise<ListingInitialGrant | RetiredGrant | undefined>;
  /** Synchronously verify freshness of a published decision before every checkpoint or stream operation. */
  isCurrent: (origin: Origin, grant: ListingInitialGrant) => boolean;
  subscribe: (invalidate: () => void) => () => void;
  /** Source-mapped transport. The owner fences writer generation and revisions on the server. */
  stream: (origin: Origin, grant: ListingInitialGrant, ...args: Parameters<Stream>) => ReturnType<Stream>;
  /** Reconcile and retire only this original action. Must work when delivery never revealed a grant. */
  abandon: (origin: Origin, selector: ListingAdmissionSelector) => Promise<void>;
  /** Notify the bootstrap cleanup owner while the shared uncertainty marker is still present. */
  abandonBootstrap?: (origin: Origin) => Promise<void>;
};

type Entry = Readonly<Resource & { question: string; pending: boolean }>;
type View = Readonly<{ admission?: ListingAdmission; entry?: Entry; closed?: true }>;
type AuthorityWatch = { unsubscribe?: () => void };
export const ListingAdmissionInput = createContext<{
  canEdit: (resource: Resource) => boolean;
  edit: (resource: Resource, question: string) => void;
  entry?: Entry;
} | null>(null);
export type ListingAdmissionProvider = {
  subscribe: (listener: () => void) => () => void;
  snapshot: () => View;
  canEdit: (resource: Resource) => boolean;
  edit: (resource: Resource, question: string) => void;
  observeRoute: () => void;
};

const TAB_FENCE = 'ai-market:listing-admission:v1';
const VISIT_FENCE = 'ai-market:listing-visit-bootstrap:v1';
const EMPTY: View = Object.freeze({});
const CLOSED: View = Object.freeze({ closed: true });
const providers = new WeakMap<Document, ListingAdmissionProvider>();

export const emptyListingAdmission = () => EMPTY;

export function settledAnonymousListingOwner(auth: ReturnType<typeof useAuthStore.getState>) {
  return auth.hydrated && !auth.isLoading && !auth.isAuthenticated && !auth.user && !auth.token && !auth.pendingTwoFactor;
}

export function createListingAdmissionProvider(document: Document, deps: ListingAdmissionDependencies): ListingAdmissionProvider {
  const existing = providers.get(document);
  if (existing) return existing;
  const win = document.defaultView;
  const deployment = deps.deployment;
  const api = deployment?.apiOrigin;
  const market = deployment?.marketplaceOrigin;
  const listeners = new Set<() => void>();
  let view = EMPTY;
  let origin: Origin | undefined;
  let entry: Entry | undefined;
  let selector: ListingAdmissionSelector | undefined;
  let key: Uint8Array | undefined;
  let issued: ListingInitialGrant | undefined;
  let decision: ListingInitialGrant | undefined;
  let deadline = 0;
  let minimumRevision = 0;
  let latestTime = 0;
  let clockFailed = false;
  let request: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sealed = false;
  let stopped = false;
  let delivering = false;
  let stopWatching: (() => void) | undefined;
  let authority: AuthorityWatch | undefined;

  function publish(next: View) {
    view = next;
    listeners.forEach(listener => listener());
  }

  function bindingIsCurrent(expected: Origin) {
    return win?.document === expected.document && win.location.origin === market
      && win.location.pathname === expected.destination && authSessionOwner() === expected.authOwner
      && settledAnonymousListingOwner(useAuthStore.getState());
  }

  function isVisible() {
    return document.visibilityState === 'visible';
  }

  function publishEntry() {
    publish(entry && isVisible() ? { entry, ...(stopped && { closed: true }) } : CLOSED);
  }

  function time(advanceClock = true) {
    try {
      const value = deps.now();
      if (typeof value === 'number' && Number.isSafeInteger(value) && value >= latestTime && !clockFailed) {
        if (advanceClock) latestTime = value;
        return value;
      }
    } catch { /* The clock owner is unavailable. */ }
    if (advanceClock) clockFailed = true;
    return undefined;
  }

  function withdraw() {
    const previous = request;
    request = undefined;
    decision = undefined;
    previous?.abort();
  }

  function suspend() {
    withdraw();
    publish(CLOSED);
  }

  function abandon() {
    if (sealed || delivering || !origin || !selector) return;
    const action = selector;
    selector = undefined;
    // The durable tab fence stays until trusted lifecycle integration resolves it.
    try { void deps.abandon(origin, action).catch(() => undefined); } catch { /* Cleanup remains pending. */ }
  }

  function stop(retainInput = false) {
    const keep = retainInput && origin && bindingIsCurrent(origin);
    if (stopped) {
      if (entry && !keep) {
        entry = undefined;
        stopWatching?.();
        publish(CLOSED);
      }
      return;
    }
    stopped = true;
    withdraw();
    clearTimeout(timer);
    key?.fill(0);
    key = undefined;
    issued = undefined;
    entry = keep && entry ? { ...entry, pending: false } : undefined;
    unwatchAuthority();
    if (!entry) stopWatching?.();
    publishEntry();
    abandon();
  }

  function clearSlot(grant: ListingInitialGrant, status: RetiredGrant['status']) {
    if (!sealed || !win) return;
    try {
      clearRetiredCheckpoint({ scope: grant.scope, storage: win.sessionStorage,
        authorization: () => ({ status }) }, grant.credential);
    } catch { /* Boot cleanup owns any remaining sealed copy. */ }
  }

  function scheduleExpiry(grant: ListingInitialGrant, now: number) {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const observed = time();
      if (observed !== undefined && observed < deadline) return scheduleExpiry(grant, observed);
      if (observed !== undefined) clearSlot(grant, 'expired');
      stop(!sealed);
    }, Math.max(0, deadline - now));
  }

  function currentGrant(expected: Origin, binding: ListingInitialGrant) {
    const now = time();
    if (stopped || !isVisible() || !bindingIsCurrent(expected) || now === undefined || now < binding.startedAt || now >= deadline
      || !decision || decision.credential !== binding.credential || !scopeMatches(decision.scope, binding.scope)) return;
    try {
      if (deps.isCurrent(expected, decision) === true) return decision;
    } catch { /* The grant owner is unavailable. */ }
  }

  async function authorize(expected: Origin, grant: ListingInitialGrant, controller: AbortController) {
    const checked = await deps.revalidate(expected, grant, controller.signal);
    if (request !== controller || controller.signal.aborted || stopped || !isVisible() || !bindingIsCurrent(expected)
      || !checked || checked.credential !== grant.credential || !scopeMatches(checked.scope, grant.scope)
      || checked.accountId !== null || checked.sessionGeneration !== grant.sessionGeneration
      || checked.startedAt !== grant.startedAt) return false;
    if (checked.status === 'revoked' || checked.status === 'expired') {
      clearSlot(grant, checked.status);
      stop();
      return false;
    }
    const now = time();
    if (checked.status !== 'active' || now === undefined || now < grant.startedAt || !Number.isSafeInteger(checked.expiresAt)
      || checked.expiresAt <= now || checked.expiresAt > deadline || !Number.isSafeInteger(checked.minimumRevision)
      || checked.minimumRevision < minimumRevision || (!sealed && checked.minimumRevision !== 0)) return false;
    deadline = checked.expiresAt;
    minimumRevision = checked.minimumRevision;
    decision = Object.freeze({ ...grant, expiresAt: deadline, minimumRevision });
    scheduleExpiry(grant, now);
    return !!currentGrant(expected, grant);
  }

  function admissionFor(expected: Origin, grant: ListingInitialGrant, material: Uint8Array): ListingAdmission {
    // Capture this publication. A suspended/older object can never regain authority.
    const publication = request;
    return {
      operation: 'restore',
      authOwner: expected.authOwner,
      credential: grant.credential,
      key: material,
      requirePreparedReturn: true,
      options: {
        scope: grant.scope,
        storage: win!.sessionStorage,
        now: () => time() ?? latestTime,
        authorization(scope, credential) {
          return request === publication && credential === grant.credential && scopeMatches(scope, grant.scope)
            ? currentGrant(expected, grant) ?? { status: 'unavailable' } : { status: 'unavailable' };
        },
      },
      async streamQuestion(question, locale, signal) {
        const active = request === publication && currentGrant(expected, grant);
        if (!active || signal.aborted || !publication) throw new Error('Listing Q&A unavailable');
        const fenced = AbortSignal.any([signal, publication.signal]);
        let response: Awaited<ReturnType<Stream>>;
        try {
          response = await deps.stream(expected, active, question, locale, fenced);
        } catch {
          throw new Error('Listing Q&A unavailable');
        }
        if (fenced.aborted || request !== publication || !currentGrant(expected, grant)) {
          if ('body' in response) void response.body.cancel().catch(() => undefined);
          throw new Error('Listing Q&A unavailable');
        }
        return response;
      },
    };
  }

  function stillStarting(expected: Origin, advanceClock = true) {
    try {
      return !stopped && bindingIsCurrent(expected) && time(advanceClock) !== undefined && deps.canStart(expected) === true;
    } catch {
      return false;
    }
  }

  function capable() {
    return !!win && httpsOrigin(api) && httpsOrigin(market) && typeof win.navigator.locks?.request === 'function'
      && typeof win.fetch === 'function' && typeof win.crypto?.randomUUID === 'function'
      && typeof deps.revalidate === 'function' && typeof deps.isCurrent === 'function'
      && typeof deps.stream === 'function' && typeof deps.abandon === 'function' && typeof deps.subscribe === 'function';
  }

  async function revalidate(expected: Origin) {
    const grant = issued;
    if (stopped || !grant || !key || !isVisible() || !bindingIsCurrent(expected)) return;
    const controller = new AbortController();
    request = controller;
    try {
      const authorized = await authorize(expected, grant, controller);
      if (request !== controller) return;
      if (!bindingIsCurrent(expected)) return stop();
      if (!isVisible()) return suspend();
      if (!sealed) {
        if (!authorized || !stillStarting(expected) || !key || !entry) return stop(true);
        const admission = admissionFor(expected, grant, key);
        const created = openCheckpoint(admission.options, 'start', admission.credential, key);
        if (created.status !== 'ready') return stop(true);
        try {
          const saved = created.checkpoint.accept({ type: 'edit-question', question: entry.question });
          if (saved.status !== 'accepted' || !currentGrant(expected, grant)) return stop(true);
          sealed = true;
          entry = undefined;
        } finally {
          created.checkpoint.release();
        }
      }
      if (authorized && key) publish({ admission: admissionFor(expected, grant, key) });
      else withdraw();
    } catch {
      if (request === controller) {
        if (!bindingIsCurrent(expected)) return stop();
        if (!isVisible()) return suspend();
        if (sealed) withdraw();
        else stop(true);
      }
    }
  }

  async function start(expected: Origin) {
    try {
      watch(expected);
      if (!watchAuthority() || !stillStarting(expected) || !win) return stop(true);
      publishEntry();

      const fetcher = win.fetch.bind(win);
      const tabStorage = win.sessionStorage;
      const sharedStorage = win.localStorage;
      const delivered = await win.navigator.locks.request(VISIT_FENCE, async () => {
        if (!stillStarting(expected) || tabStorage.getItem(TAB_FENCE) !== null || sharedStorage.getItem(VISIT_FENCE) !== null) return;
        // Hold the origin-wide lock until Set-Cookie processing and this admission have settled.
        // Leave the marker if the bootstrap acknowledgement is uncertain, even across a crash.
        sharedStorage.setItem(VISIT_FENCE, 'pending');
        let acknowledged = false;
        try {
          if (!await bootstrapListingVisit(fetcher, api) || !bindingIsCurrent(expected) || (stopped && !entry)) return;
          sharedStorage.removeItem(VISIT_FENCE);
          acknowledged = true;
        } finally {
          if (!acknowledged) {
            try { void deps.abandonBootstrap?.(expected).catch(() => undefined); } catch { /* Cleanup remains pending. */ }
          }
        }
        if (!stillStarting(expected)) return;

        // The original lock-held action can finish while hidden. Only the selector goes over the wire.
        const candidate = Object.freeze({
          admissionId: win.crypto.randomUUID(), listingId: expected.listingId, destination: expected.destination,
        });
        // A non-bearer selector lets a trusted owner discover the exact old action after reload.
        tabStorage.setItem(TAB_FENCE, JSON.stringify(candidate));
        selector = candidate;
        delivering = true;
        try {
          return await deliverListingCheckpoint(fetcher, api, candidate);
        } finally {
          delivering = false;
          if (stopped) abandon();
        }
      });
      if (!delivered) return stop(true);
      if (stopped || !bindingIsCurrent(expected)) {
        delivered.key.fill(0);
        return stop(true);
      }
      ({ key, grant: issued } = delivered);
      deadline = issued.expiresAt;
      const now = time();
      if (now === undefined || now < issued.startedAt || now >= deadline) return stop(true);
      scheduleExpiry(issued, now);
      await revalidate(expected);
    } catch {
      stop(true);
    }
  }

  function observeRoute() {
    if (origin && !bindingIsCurrent(origin)) stop();
  }

  function invalidate(expected: Origin) {
    if (stopped) return;
    if (!bindingIsCurrent(expected)) return stop();
    if (!sealed) return stop(true);
    suspend();
    void revalidate(expected);
  }

  function releaseAuthority(unsubscribe?: () => void) {
    try { unsubscribe?.(); } catch { /* Local authority is already withdrawn. */ }
  }

  function unwatchAuthority() {
    const unsubscribe = authority?.unsubscribe;
    authority = undefined;
    releaseAuthority(unsubscribe);
  }

  function watchAuthority() {
    if (authority) return !!authority.unsubscribe;
    // Install the identity first so synchronous notifications and stale callbacks can be fenced.
    const watcher: AuthorityWatch = {};
    authority = watcher;
    try {
      const unsubscribe = deps.subscribe(() => {
        if (authority !== watcher) return;
        if (origin) invalidate(origin);
        else if (watcher.unsubscribe) publish({});
      });
      if (typeof unsubscribe === 'function') {
        if (authority === watcher) {
          watcher.unsubscribe = unsubscribe;
          return true;
        }
        releaseAuthority(unsubscribe);
      }
    } catch { /* The authority owner is unavailable. */ }
    return false;
  }

  function watch(expected: Origin) {
    const visibility = () => {
      if (!bindingIsCurrent(expected)) return stop();
      if (!isVisible()) return suspend();
      if (entry) publishEntry();
      if (!request) void revalidate(expected);
    };
    const stopAuth = useAuthStore.subscribe(() => {
      // Auth changes while hidden still retire the original owner.
      if (!bindingIsCurrent(expected)) stop();
    });
    const stopOwner = subscribeAuthSessionOwner(() => stop());
    const focus = (event: Event) => {
      if (event.target !== win) return;
      if (sealed && (!request || decision)) invalidate(expected);
      else observeRoute();
    };
    const pageshow = (event: PageTransitionEvent) => { if (event.persisted) retire(); };
    win!.addEventListener('focus', focus, true);
    win!.addEventListener('pageshow', pageshow, true);
    win!.addEventListener('pagehide', retire, true);
    win!.addEventListener('popstate', observeRoute, true);
    document.addEventListener('visibilitychange', visibility, true);
    stopWatching = () => {
      stopAuth();
      stopOwner();
      win!.removeEventListener('focus', focus, true);
      win!.removeEventListener('pageshow', pageshow, true);
      win!.removeEventListener('pagehide', retire, true);
      win!.removeEventListener('popstate', observeRoute, true);
      document.removeEventListener('visibilitychange', visibility, true);
    };
  }

  function retire() { stop(); }

  function canEdit(resource: Resource) {
    if (stopped || sealed || (authority && !authority.unsubscribe) || !isVisible()
      || !canonicalUUID.test(resource.listingId) || resource.listingId.length !== 36
      || !resource.destination || /[?#]/.test(resource.destination)
      || validateListingRedirect(resource.destination) !== resource.destination
      || LISTING_UUID.test(resource.destination.slice('/listings/'.length))
      || resource.destination.toLowerCase().endsWith('.md')
      || (origin && (origin.listingId !== resource.listingId || origin.destination !== resource.destination))) return false;
    const expected = origin ?? { ...resource, document, authOwner: authSessionOwner() };
    return capable() && stillStarting(expected, false);
  }

  const provider: ListingAdmissionProvider = {
    subscribe(listener) {
      listeners.add(listener);
      if (!origin && !stopped && !authority && capable()) {
        watchAuthority();
        // Recheck eligibility after attaching, including changes since the last render.
        publish({});
      }
      return () => {
        listeners.delete(listener);
        if (!listeners.size && !origin) unwatchAuthority();
      };
    },
    snapshot: () => view,
    canEdit,
    observeRoute,
    edit(resource, question) {
      observeRoute();
      if ((!origin && !question) || !canEdit(resource)) return;
      const starting = !origin;
      origin ??= Object.freeze({ ...resource, document, authOwner: authSessionOwner() });
      entry = { ...resource, question, pending: true };
      if (starting) void start(origin);
      else publishEntry();
    },
  };
  providers.set(document, provider);
  return provider;
}
