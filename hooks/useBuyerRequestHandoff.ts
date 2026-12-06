'use client';

import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { searchBuyerRequestOffer, saveBuyerRequestDraft } from '@/api/buyer-request-handoff';
import {
  accessTokenSessionClaims, authSessionOwner, authSessionOwnerSignalAvailable,
  installAuthSessionOwnerSignals, subscribeAuthSessionOwner,
} from '@/lib/auth-session-owner';
import { BUYER_REQUEST_OFFER_MS, type BuyerRequestOffer, type BuyerRequestSave } from '@/lib/buyer-request-handoff';
import { useAuthStore } from '@/store/auth';
import { currentMarketplaceSearchSequence } from './useSearchListings';

type Screen =
  | { kind: 'idle' | 'offered' | 'saving' | 'retry' | 'recovery' | 'rejected' | 'conflict' }
  | { kind: 'editing'; description: string }
  | { kind: 'saved'; id: string };

function session() {
  const { hydrated, isLoading, isAuthenticated, user, token } = useAuthStore.getState();
  if (!hydrated || isLoading || !isAuthenticated || !user?.id || !token) return null;
  const claims = accessTokenSessionClaims(token);
  if (claims?.sub === user.id && typeof claims.session_id === 'string' && claims.session_id
    && typeof claims.refresh_family === 'string' && claims.refresh_family) {
    return { id: user.id, token, sessionId: claims.session_id, family: claims.refresh_family };
  }
  return null;
}

interface Visit {
  query: string;
  target: string;
  previous: string;
  owner: number;
  id: string;
  sessionId: string;
  family: string;
  afterRequest: number;
  deadline: number;
  abort: AbortController;
  timer?: ReturnType<typeof setTimeout>;
  request?: number;
  offer?: BuyerRequestOffer;
  body?: BuyerRequestSave;
  step: 'waiting' | 'offered' | 'editing' | 'saving' | 'retry' | 'done';
  possiblySaved: boolean;
}

const isForeground = () => document.visibilityState === 'visible' && navigator.onLine !== false;
const remaining = (visit: Visit) => Math.min(
  visit.deadline - performance.now(),
  visit.offer ? visit.offer.expires_at * 1000 - Date.now() : Infinity,
);

function currentSession(visit: Visit) {
  const now = session();
  return now && now.id === visit.id && now.sessionId === visit.sessionId && now.family === visit.family
    && visit.owner === authSessionOwner() && authSessionOwnerSignalAvailable() && isForeground()
    ? now : null;
}

function discard(visit: Visit) {
  clearTimeout(visit.timer);
  visit.abort.abort();
  visit.offer = undefined;
  visit.body = undefined;
}

export function useBuyerRequestHandoff(
  profile: 'confidence_v1' | undefined, context: string, observation: { id: number; exactZero: boolean } | undefined, pageSize: number,
) {
  const [screen, setScreen] = useState<Screen>({ kind: 'idle' });
  const active = useRef<Visit | null>(null);
  const mounted = useRef(false);
  const recovering = useRef(false);
  const exactZeroId = observation?.exactZero ? observation.id : undefined;
  const observedId = observation?.id;
  const currentView = useRef({ context, exactZeroId });
  const allowed = profile === 'confidence_v1';

  const invalidate = useCallback(() => {
    const visit = active.current;
    if (!visit) return;
    active.current = null;
    if (visit.possiblySaved) recovering.current = true;
    discard(visit);
    setScreen({ kind: recovering.current ? 'recovery' : 'idle' });
  }, []);

  useLayoutEffect(() => {
    if (!allowed) return;
    const uninstall = installAuthSessionOwnerSignals(invalidate);
    mounted.current = true;
    setScreen({ kind: recovering.current ? 'recovery' : 'idle' });
    const unsubscribeOwner = subscribeAuthSessionOwner(invalidate);
    const unsubscribeAuth = useAuthStore.subscribe(() => {
      if (active.current && !currentSession(active.current)) invalidate();
    });
    window.addEventListener('blur', invalidate);
    window.addEventListener('focus', invalidate);
    window.addEventListener('pagehide', invalidate);
    window.addEventListener('popstate', invalidate);
    window.addEventListener('hashchange', invalidate);
    window.addEventListener('offline', invalidate);
    document.addEventListener('visibilitychange', invalidate);
    document.addEventListener('resume', invalidate);
    return () => {
      mounted.current = false;
      unsubscribeOwner();
      unsubscribeAuth();
      uninstall();
      window.removeEventListener('blur', invalidate);
      window.removeEventListener('focus', invalidate);
      window.removeEventListener('pagehide', invalidate);
      window.removeEventListener('popstate', invalidate);
      window.removeEventListener('hashchange', invalidate);
      window.removeEventListener('offline', invalidate);
      document.removeEventListener('visibilitychange', invalidate);
      document.removeEventListener('resume', invalidate);
      if (active.current) {
        if (active.current.possiblySaved) recovering.current = true;
        discard(active.current);
        active.current = null;
      }
    };
  }, [allowed, invalidate]);

  const check = useCallback((visit: Visit) => {
    if (active.current !== visit) return null;
    const auth = currentSession(visit);
    const view = currentView.current;
    if (auth && remaining(visit) > 0 && view.context === visit.target
      && view.exactZeroId === visit.request) return auth;
    invalidate();
    return null;
  }, [invalidate]);

  useLayoutEffect(() => {
    currentView.current = { context, exactZeroId };
    const visit = active.current;
    if (!allowed || !visit) return;
    if (visit.request !== undefined) {
      if (visit.step !== 'done') check(visit);
      else if (context !== visit.target) invalidate();
      return;
    }
    if (context !== visit.target) {
      if (context !== visit.previous) invalidate();
      return;
    }
    visit.previous = visit.target;
    const auth = currentSession(visit);
    if (observedId === undefined || observedId <= visit.afterRequest) return;
    if (!auth || exactZeroId !== observedId) { invalidate(); return; }
    visit.request = exactZeroId;
    void searchBuyerRequestOffer(visit.query, pageSize, auth.token, visit.abort.signal).then(offer => {
      if (!check(visit)) return;
      if (!offer) { invalidate(); return; }
      visit.offer = offer;
      visit.deadline = Math.min(visit.deadline, performance.now() + offer.expires_at * 1000 - Date.now());
      clearTimeout(visit.timer);
      visit.timer = setTimeout(invalidate, remaining(visit));
      visit.step = 'offered';
      setScreen({ kind: 'offered' });
    });
  }, [allowed, check, context, exactZeroId, invalidate, observedId, pageSize]);

  function startSearch(path: string, params: URLSearchParams) {
    invalidate();
    if (!mounted.current || !allowed || recovering.current || path !== '/search'
      || !authSessionOwnerSignalAvailable() || !isForeground()) return false;
    const query = params.get('q');
    // No narrowing, duplicate keys, paging or unknown scope.
    if (!query || query.length > 500 || [...params.keys()].length !== 1) return false;
    const auth = session();
    if (!auth) return false;
    const target = `${path}?${params}`;
    active.current = {
      query, target, previous: context, owner: authSessionOwner(),
      id: auth.id, sessionId: auth.sessionId, family: auth.family,
      afterRequest: currentMarketplaceSearchSequence(), deadline: performance.now() + BUYER_REQUEST_OFFER_MS,
      abort: new AbortController(), timer: setTimeout(invalidate, BUYER_REQUEST_OFFER_MS),
      step: 'waiting', possiblySaved: false,
    };
    return target === context;
  }

  function confirm() {
    const visit = active.current;
    if (!visit || visit.step !== 'offered' || !check(visit)) return;
    visit.step = 'editing';
    setScreen({ kind: 'editing', description: visit.query });
  }

  async function submit(description?: string) {
    const visit = active.current;
    if (!visit?.offer || !check(visit)) return;
    const retry = visit.step === 'retry';
    if (!retry) {
      if (visit.step !== 'editing' || description === undefined) return;
      const accepted = description.trim();
      if (accepted.length < 20 || accepted.length > 10_000 || accepted.includes('\0')) return;
      const { version, decision_id, proof } = visit.offer;
      visit.body = Object.freeze({ version, decision_id, proof, draft: Object.freeze({ description: accepted }) });
    }
    if (!visit.body) return;
    visit.step = 'saving';
    setScreen({ kind: 'saving' });
    const outcome = await saveBuyerRequestDraft(visit.body, visit.id, token => {
      if (check(visit)?.token !== token) throw new Error('Draft admission ended');
    }, () => { visit.possiblySaved = true; }, visit.abort.signal);
    if (!check(visit)) return;

    if (outcome.kind === 'unresolved' && !retry) {
      visit.step = 'retry';
      setScreen({ kind: 'retry' });
      return;
    }
    if (outcome.kind === 'unresolved' || (retry && outcome.kind === 'rejected')) {
      visit.possiblySaved = true;
      invalidate();
      return;
    }
    visit.possiblySaved = false;
    visit.step = 'done';
    discard(visit);
    setScreen(outcome.kind === 'saved' ? outcome : { kind: outcome.kind });
  }

  return { screen: allowed ? screen : { kind: 'idle' } as const, startSearch, invalidate, confirm, submit };
}
