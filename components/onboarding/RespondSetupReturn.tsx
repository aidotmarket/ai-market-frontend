'use client';

import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import { authSessionOwner, subscribeAuthSessionOwner } from '@/lib/auth-session-owner';
import { openRespondCheckpoint, prepareRespondSetup, RespondContinuity } from '@/lib/continuity/respond';
import { useAuthStore } from '@/store/auth';

type Navigate = (href: string) => void;

export const RespondSettingsDeparture = createContext<(href: string, navigate: Navigate) => void>(
  (href, navigate) => navigate(href),
);

const currentRoute = () => window.location.pathname + window.location.hash;

export function useRespondSetupReturn(pathname: string) {
  const admission = useContext(RespondContinuity);
  const setup = admission?.sellerSetup;
  const token = useAuthStore(state => state.token);
  const accountId = useAuthStore(state => state.user?.id);
  const owner = useSyncExternalStore(subscribeAuthSessionOwner, authSessionOwner, authSessionOwner);
  const intent = admission?.authOwner === owner && setup?.intent?.accountId === accountId ? setup?.intent : undefined;
  const visit = useMemo(() => ({
    watching: false, hidden: false, departedFrom: null as string | null, abandoned: false,
  }), [admission, accountId, owner, pathname, token]);
  const [availableVisit, setAvailableVisit] = useState<typeof visit | null>(null);
  const [failure, setFailure] = useState<{
    visit: typeof visit;
    from: string;
    ordinary?: () => void;
  } | null>(null);

  const read = useCallback(() => {
    if (!visit.watching || visit.hidden || visit.abandoned || !admission || !intent || !token) return null;
    const from = currentRoute();
    const current = () => {
      const auth = useAuthStore.getState();
      return visit.watching && !visit.hidden && !visit.abandoned && visit.departedFrom !== from
        && document.visibilityState !== 'hidden' && !window.location.search
        && (pathname === '/dashboard' || pathname === '/dashboard/settings')
        && window.location.pathname === pathname && currentRoute() === from
        && authSessionOwner() === owner && auth.hydrated && auth.isAuthenticated
        && auth.user?.id === accountId && auth.token === token;
    };
    if (!current()) return null;
    const opened = openRespondCheckpoint(admission, intent.accountId, current, from);
    if (opened.status !== 'ready') return null;
    opened.checkpoint.release();
    return current() ? from : null;
  }, [accountId, admission, intent, owner, pathname, token, visit]);

  useLayoutEffect(() => {
    if (!intent || !setup) return;
    const refresh = () => setAvailableVisit(read() ? visit : null);
    const routeChanged = () => {
      setFailure(previous => previous?.from === currentRoute() ? previous : null);
      refresh();
    };
    const hide = () => {
      visit.hidden = true;
      setFailure(null);
      setAvailableVisit(null);
    };
    const show = () => {
      visit.hidden = false;
      refresh();
    };
    let unsubscribe: () => void;
    try {
      unsubscribe = setup.navigation.subscribe(refresh);
    } catch {
      return;
    }
    visit.watching = true;
    window.addEventListener('focus', refresh);
    window.addEventListener('pageshow', show);
    window.addEventListener('popstate', routeChanged);
    window.addEventListener('hashchange', routeChanged);
    window.addEventListener('pagehide', hide);
    document.addEventListener('visibilitychange', refresh);
    refresh();
    return () => {
      visit.watching = false;
      unsubscribe();
      window.removeEventListener('focus', refresh);
      window.removeEventListener('pageshow', show);
      window.removeEventListener('popstate', routeChanged);
      window.removeEventListener('hashchange', routeChanged);
      window.removeEventListener('pagehide', hide);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [intent, read, setup, visit]);

  function depart(to: string, navigate: Navigate, allowOrdinary: boolean) {
    if (!setup || !intent || visit.abandoned) {
      if (allowOrdinary) navigate(to);
      return;
    }
    const route = currentRoute();
    const from = read();
    const revision = intent.revision;
    if (from && prepareRespondSetup(setup.navigation, intent, from, to) && read() === from && intent.revision === revision) {
      // The exact destination may already be the current Settings fragment.
      if (from !== to) {
        visit.departedFrom = from;
        setAvailableVisit(null);
      }
      setFailure(null);
      navigate(to);
      return;
    }
    setAvailableVisit(null);
    setFailure({
      visit,
      from: route,
      ordinary: allowOrdinary ? () => {
        const auth = useAuthStore.getState();
        if (visit.hidden || document.visibilityState === 'hidden' || currentRoute() !== route
          || authSessionOwner() !== owner || !auth.isAuthenticated || !auth.hydrated
          || auth.user?.id !== accountId || auth.token !== token) return;
        // Fence the current visit and discard any prepared handoff before ordinary navigation.
        setup.navigation.abandon(intent);
        visit.abandoned = true;
        setAvailableVisit(null);
        setFailure(null);
        navigate(to);
      } : undefined,
    });
  }

  return {
    returnControl: intent && availableVisit === visit
      ? <RespondSetupReturn depart={navigate => depart(intent.scope.destination, navigate, false)} /> : null,
    notice: failure?.visit === visit && (
      <div className="fixed left-5 top-5 z-50 max-w-xs rounded-lg border border-amber-200 bg-white p-3 text-sm shadow-lg">
        <p role="status">Return to your response draft is unavailable.</p>
        {failure.ordinary && (
          <button type="button" className="mt-2 font-semibold text-[#3F51B5] underline" onClick={failure.ordinary}>
            Continue setup without draft return
          </button>
        )}
      </div>
    ),
    openSettings: (href: string, navigate: Navigate) => depart(href, navigate, true),
  };
}

function RespondSetupReturn({ depart }: { depart: (navigate: Navigate) => void }) {
  const router = useRouter();
  return (
    <button type="button" className="mb-4 text-sm text-[#3F51B5] underline" onClick={() => depart(href => router.push(href))}>
      Return to your response draft
    </button>
  );
}
