'use client';

import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { searchBuyerRequestOffer, saveBuyerRequestDraft } from '@/api/buyer-request-handoff';
import {
  accessTokenSessionClaims, authSessionOwner, authSessionOwnerSignalAvailable,
  installAuthSessionOwnerSignals, subscribeAuthSessionOwner,
} from '@/lib/auth-session-owner';
import {
  BUYER_REQUEST_LIST_PATH, BUYER_REQUEST_OFFER_MS, type BuyerRequestOffer, type BuyerRequestSave,
} from '@/lib/buyer-request-handoff';
import { useAuthStore } from '@/store/auth';

type Screen =
  | { kind: 'idle' | 'offered' | 'saving' | 'retry' | 'recovery' | 'rejected' | 'conflict' }
  | { kind: 'editing'; description: string }
  | { kind: 'saved'; id: string };

function session() {
  const { hydrated, isLoading, isAuthenticated, user, token } = useAuthStore.getState();
  if (!hydrated || isLoading || !isAuthenticated || !user?.id || !token) return null;
  const claims = accessTokenSessionClaims(token);
  if (claims?.sub === user.id && typeof claims.session_id === 'string' && claims.session_id) {
    return { id: user.id, token };
  }
  return null;
}

interface Owner {
  owner: number;
  id: string;
}

type RefreshForHandoff = () => Promise<number | undefined>;

interface Visit extends Owner {
  query: string;
  target: string;
  previous: string;
  deadline: number;
  abort: AbortController;
  timer?: ReturnType<typeof setTimeout>;
  resultId?: number;
  request?: number;
  offer?: BuyerRequestOffer;
  body?: BuyerRequestSave;
  step: 'waiting' | 'reading' | 'offered' | 'editing' | 'saving' | 'retry' | 'done';
  possiblySaved: boolean;
}

const isForeground = () => document.visibilityState === 'visible' && navigator.onLine !== false;
const remaining = (visit: Visit) => Math.min(
  visit.deadline - performance.now(),
  visit.offer ? visit.offer.expires_at * 1000 - Date.now() : Infinity,
);

function currentSession(visit: Visit) {
  const now = session();
  // The backend owns session lineage. A normal refresh can rotate the session ID.
  return now && now.id === visit.id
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
  refreshForHandoff: RefreshForHandoff,
) {
  const [screen, setScreen] = useState<Screen>({ kind: 'idle' });
  const [submittedResultId, setSubmittedResultId] = useState<number>();
  const active = useRef<Visit | null>(null);
  const mounted = useRef(false);
  const recovery = useRef<Owner | 'retired' | null>(null);
  const exactZeroId = observation?.exactZero ? observation.id : undefined;
  const observedId = observation?.id;
  const currentView = useRef({ context, exactZeroId });
  const allowed = profile === 'confidence_v1';

  const invalidate = useCallback(() => {
    const visit = active.current;
    if (!visit) return;
    active.current = null;
    if (visit.possiblySaved) recovery.current = { owner: visit.owner, id: visit.id };
    discard(visit);
    setScreen({ kind: visit.possiblySaved ? 'recovery' : 'idle' });
  }, []);

  useLayoutEffect(() => {
    if (!allowed) return;
    const uninstall = installAuthSessionOwnerSignals(invalidate);
    mounted.current = true;
    setScreen({ kind: 'idle' });
    const unsubscribeOwner = subscribeAuthSessionOwner(change => {
      invalidate();
      const pending = recovery.current;
      if (!pending || pending === 'retired') return;
      recovery.current = 'retired';
      if (change !== 'restore' || pending.owner + 1 !== authSessionOwner()
        || !authSessionOwnerSignalAvailable() || session()?.id !== pending.id) return;
      setScreen({ kind: 'idle' });
      // The fixed destination uses the dashboard's normal auth gate.
      // Document navigation keeps the search URL out of the referrer.
      const link = document.createElement('a');
      link.href = BUYER_REQUEST_LIST_PATH;
      link.referrerPolicy = 'no-referrer';
      link.click();
    });
    const unsubscribeAuth = useAuthStore.subscribe(() => {
      if (active.current && !currentSession(active.current)) invalidate();
      const pending = recovery.current;
      if (pending && pending !== 'retired' && session()?.id !== pending.id) {
        recovery.current = 'retired';
      }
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
        if (active.current.possiblySaved) recovery.current = 'retired';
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

  const readSubmittedSearch = useCallback((visit: Visit, refresh: RefreshForHandoff) => {
    if (!currentSession(visit) || remaining(visit) <= 0) { invalidate(); return; }
    visit.step = 'reading';
    void refresh().then(id => {
      if (active.current !== visit) return;
      if (id === undefined) { invalidate(); return; }
      visit.resultId = id;
      setSubmittedResultId(id);
    }, () => {
      if (active.current === visit) invalidate();
    });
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
      if (visit.step !== 'waiting' || context !== visit.previous) invalidate();
      return;
    }
    if (visit.step === 'waiting') {
      readSubmittedSearch(visit, refreshForHandoff);
      return;
    }
    if (submittedResultId === undefined || visit.resultId !== submittedResultId
      || observedId === undefined || observedId < submittedResultId) return;
    const auth = currentSession(visit);
    if (!auth || remaining(visit) <= 0 || exactZeroId !== submittedResultId) { invalidate(); return; }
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
  }, [allowed, check, context, exactZeroId, invalidate, observedId, pageSize, readSubmittedSearch, refreshForHandoff, submittedResultId]);

  function startSearch(path: string, params: URLSearchParams, source: URLSearchParams) {
    invalidate();
    if (!mounted.current || !allowed || recovery.current || path !== '/search'
      || !authSessionOwnerSignalAvailable() || !isForeground()) return;
    const sourceKeys = [...source.keys()];
    if (new Set(sourceKeys).size !== sourceKeys.length) return;
    const query = params.get('q');
    // No narrowing, duplicate keys, paging or unknown scope.
    if (!query || query.length > 500 || [...params.keys()].length !== 1) return;
    const auth = session();
    if (!auth) return;
    const target = `${path}?${params}`;
    const visit: Visit = {
      query, target, previous: context, owner: authSessionOwner(),
      id: auth.id,
      deadline: performance.now() + BUYER_REQUEST_OFFER_MS,
      abort: new AbortController(), timer: setTimeout(invalidate, BUYER_REQUEST_OFFER_MS),
      step: 'waiting', possiblySaved: false,
    };
    active.current = visit;
    if (target === context) readSubmittedSearch(visit, refreshForHandoff);
  }

  function retireRecovery() {
    if (!active.current?.possiblySaved && (!recovery.current || recovery.current === 'retired')) return;
    invalidate();
    recovery.current = 'retired';
    setScreen({ kind: 'idle' });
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

  return { screen: allowed ? screen : { kind: 'idle' } as const, startSearch, invalidate, confirm, submit, retireRecovery };
}
