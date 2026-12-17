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
};

type Entry = Readonly<Resource & { question: string; pending: boolean }>;
type View = Readonly<{ admission?: ListingAdmission; entry?: Entry; closed?: true }>;
export const ListingAdmissionInput = createContext<{
  edit: (resource: Resource, question: string) => void;
  entry?: Entry;
  closed?: true;
} | null>(null);
export type ListingAdmissionProvider = {
  subscribe: (listener: () => void) => () => void;
  snapshot: () => View;
  edit: (resource: Resource, question: string) => void;
  observeRoute: () => void;
};

const TAB_FENCE = 'ai-market:listing-admission:v1';
const VISIT_FENCE = 'ai-market:listing-visit-bootstrap:v1';
const EMPTY: View = Object.freeze({});
const CLOSED: View = Object.freeze({ closed: true });
const providers = new WeakMap<Document, ListingAdmissionProvider>();

export const emptyListingAdmission = () => EMPTY;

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

  function publish(next: View) {
    view = next;
    listeners.forEach(listener => listener());
  }

  function bindingIsCurrent(expected: Origin) {
    const auth = useAuthStore.getState();
    return win?.document === expected.document && win.location.origin === market
      && win.location.pathname === expected.destination && document.visibilityState === 'visible'
      && authSessionOwner() === expected.authOwner && auth.hydrated && !auth.isLoading
      && !auth.isAuthenticated && !auth.user && !auth.token && !auth.pendingTwoFactor;
  }

  function time() {
    try {
      const value = deps.now();
      if (typeof value === 'number' && Number.isSafeInteger(value) && value >= latestTime && !clockFailed) {
        latestTime = value;
        return value;
      }
    } catch { /* The clock owner is unavailable. */ }
    clockFailed = true;
    return undefined;
  }

  function withdraw() {
    request?.abort();
    request = undefined;
    decision = undefined;
  }

  function abandon() {
    if (sealed || delivering || !origin || !selector) return;
    const action = selector;
    selector = undefined;
    // The durable tab fence stays until trusted lifecycle integration resolves it.
    try { void deps.abandon(origin, action).catch(() => undefined); } catch { /* Cleanup remains pending. */ }
  }

  function stop(retainInput = false) {
    if (stopped) {
      if (!retainInput && view.entry) {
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
    if (!retainInput || !view.entry) stopWatching?.();
    publish(retainInput && view.entry ? { entry: { ...view.entry, pending: false }, closed: true } : CLOSED);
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
      stop();
    }, Math.max(0, deadline - now));
  }

  function currentGrant(expected: Origin, binding: ListingInitialGrant) {
    const now = time();
    if (stopped || !bindingIsCurrent(expected) || now === undefined || now < binding.startedAt || now >= deadline
      || !decision || decision.credential !== binding.credential || !scopeMatches(decision.scope, binding.scope)) return;
    try {
      if (deps.isCurrent(expected, decision) === true) return decision;
    } catch { /* The grant owner is unavailable. */ }
  }

  async function authorize(expected: Origin, grant: ListingInitialGrant, controller: AbortController) {
    const checked = await deps.revalidate(expected, grant, controller.signal);
    const now = time();
    if (request !== controller || controller.signal.aborted || stopped || !bindingIsCurrent(expected)
      || !checked || checked.credential !== grant.credential || !scopeMatches(checked.scope, grant.scope)
      || checked.accountId !== null || checked.sessionGeneration !== grant.sessionGeneration
      || checked.startedAt !== grant.startedAt) return false;
    if (checked.status === 'revoked' || checked.status === 'expired') {
      clearSlot(grant, checked.status);
      stop();
      return false;
    }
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

  function stillStarting(expected: Origin) {
    try {
      return !stopped && bindingIsCurrent(expected) && time() !== undefined && deps.canStart(expected) === true;
    } catch {
      return false;
    }
  }

  async function start(expected: Origin) {
    try {
      const capable = !!win && httpsOrigin(api) && httpsOrigin(market) && !!win.navigator.locks
        && typeof deps.revalidate === 'function' && typeof deps.isCurrent === 'function'
        && typeof deps.stream === 'function' && typeof deps.abandon === 'function' && typeof deps.subscribe === 'function';
      const watching = watch(expected, capable);
      if (!capable || !watching || !stillStarting(expected)) return stop(bindingIsCurrent(expected));

      const fetcher = win.fetch.bind(win);
      const tabStorage = win.sessionStorage;
      const sharedStorage = win.localStorage;
      const delivered = await win.navigator.locks.request(VISIT_FENCE, async () => {
        if (!stillStarting(expected) || tabStorage.getItem(TAB_FENCE) !== null || sharedStorage.getItem(VISIT_FENCE) !== null) return;
        // Hold the origin-wide lock until Set-Cookie processing and this admission have settled.
        // Leave the marker if the bootstrap acknowledgement is uncertain, even across a crash.
        sharedStorage.setItem(VISIT_FENCE, 'pending');
        if (!await bootstrapListingVisit(fetcher, api)) return;
        sharedStorage.removeItem(VISIT_FENCE);
        if (!stillStarting(expected)) return;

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
      if (!stillStarting(expected)) {
        delivered.key.fill(0);
        return stop();
      }
      ({ key, grant: issued } = delivered);
      deadline = issued.expiresAt;
      const now = time();
      if (now === undefined || now < issued.startedAt || now >= deadline) return stop(true);
      scheduleExpiry(issued, now);
      const controller = new AbortController();
      request = controller;
      if (!await authorize(expected, issued, controller) || !stillStarting(expected)) return stop(bindingIsCurrent(expected));
      if (!key || !issued || !view.entry) return stop();
      const admission = admissionFor(expected, issued, key);
      const created = openCheckpoint(admission.options, 'start', admission.credential, key);
      if (created.status !== 'ready') return stop(true);
      try {
        const saved = created.checkpoint.accept({ type: 'edit-question', question: view.entry.question });
        if (saved.status !== 'accepted' || !currentGrant(expected, issued)) return stop(bindingIsCurrent(expected));
        sealed = true;
        publish({ admission });
      } finally {
        created.checkpoint.release();
      }
    } catch {
      stop(bindingIsCurrent(expected));
    }
  }

  function observeRoute() {
    if (origin && !bindingIsCurrent(origin)) stop();
  }

  function watch(expected: Origin, capable: boolean) {
    const invalidate = () => {
      if (stopped) return;
      if (!sealed || !issued || !key) return stop(bindingIsCurrent(expected));
      withdraw();
      publish(CLOSED);
      if (!bindingIsCurrent(expected)) return;
      const grant = issued;
      const controller = new AbortController();
      request = controller;
      void authorize(expected, grant, controller).then(ok => {
        if (ok && request === controller && key) publish({ admission: admissionFor(expected, grant, key) });
      }).catch(() => undefined);
    };
    const stopAuth = useAuthStore.subscribe(() => {
      // Auth changes while hidden still retire the original owner.
      const auth = useAuthStore.getState();
      if (!auth.hydrated || auth.isLoading || auth.isAuthenticated || auth.user || auth.token || auth.pendingTwoFactor) stop();
    });
    const stopOwner = subscribeAuthSessionOwner(() => stop());
    const focus = (event: Event) => { if (event.target === win) invalidate(); };
    const pageshow = (event: PageTransitionEvent) => { if (event.persisted) invalidate(); };
    win!.addEventListener('focus', focus, true);
    win!.addEventListener('pageshow', pageshow, true);
    win!.addEventListener('pagehide', retire, true);
    win!.addEventListener('popstate', observeRoute, true);
    document.addEventListener('visibilitychange', invalidate, true);
    stopWatching = () => {
      stopAuth();
      stopOwner();
      win!.removeEventListener('focus', focus, true);
      win!.removeEventListener('pageshow', pageshow, true);
      win!.removeEventListener('pagehide', retire, true);
      win!.removeEventListener('popstate', observeRoute, true);
      document.removeEventListener('visibilitychange', invalidate, true);
    };
    if (!capable) return false;
    const stopAuthority = deps.subscribe(invalidate);
    if (typeof stopAuthority !== 'function') return false;
    if (stopped) stopAuthority();
    else {
      const unsubscribe = stopWatching;
      stopWatching = () => {
        unsubscribe?.();
        try { stopAuthority(); } catch { /* Local authority is already withdrawn. */ }
      };
    }
    return true;
  }

  function retire() { stop(); }

  const provider: ListingAdmissionProvider = {
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    snapshot: () => view,
    observeRoute,
    edit(resource, question) {
      if (stopped || sealed || !canonicalUUID.test(resource.listingId) || resource.listingId.length !== 36
        || !resource.destination || /[?#]/.test(resource.destination)
        || validateListingRedirect(resource.destination) !== resource.destination
        || LISTING_UUID.test(resource.destination.slice('/listings/'.length))
        || resource.destination.toLowerCase().endsWith('.md')) return;
      if (origin) {
        if (origin.listingId === resource.listingId && origin.destination === resource.destination && bindingIsCurrent(origin)) {
          publish({ entry: { ...resource, question, pending: true } });
        }
        return;
      }
      if (!question) return;
      const entry = Object.freeze({ ...resource, document, authOwner: authSessionOwner() });
      if (!bindingIsCurrent(entry)) return;
      origin = entry;
      publish({ entry: { ...resource, question, pending: true } });
      void start(entry);
    },
  };
  providers.set(document, provider);
  return provider;
}
