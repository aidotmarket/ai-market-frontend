'use client';

import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import { authSessionOwner, subscribeAuthSessionOwner } from '@/lib/auth-session-owner';
import { abandonRespondSetup, isAbandonedRespondSetup, openRespondCheckpoint, prepareRespondSetup, RespondContinuity } from '@/lib/continuity/respond';
import { useAuthStore } from '@/store/auth';

type Navigate = (href: string) => void;

export const RespondSettingsDeparture = createContext<(href: string, navigate: Navigate) => void>(
  (href, navigate) => navigate(href),
);

const currentRoute = () => window.location.pathname + window.location.hash;
const currentLocation = () => window.location.pathname + window.location.search + window.location.hash;

export function useRespondSetupReturn(pathname: string) {
  const admission = useContext(RespondContinuity);
  const setup = admission?.sellerSetup;
  const token = useAuthStore(state => state.token);
  const accountId = useAuthStore(state => state.user?.id);
  const owner = useSyncExternalStore(subscribeAuthSessionOwner, authSessionOwner, authSessionOwner);
  const intent = admission?.authOwner === owner && setup?.intent?.accountId === accountId ? setup?.intent : undefined;
  const visit = useMemo(() => ({
    watching: false, hidden: false, departedFrom: null as string | null,
  }), [admission, accountId, owner, pathname, token]);
  const [availableVisit, setAvailableVisit] = useState<typeof visit | null>(null);
  const [failure, setFailure] = useState<{
    visit: typeof visit;
    from: string;
    abandonFailed?: boolean;
    ordinary?: () => void;
  } | null>(null);

  const read = useCallback(() => {
    if (!visit.watching || visit.hidden || !admission || !intent || !token) return null;
    const from = currentRoute();
    const current = () => {
      const auth = useAuthStore.getState();
      return visit.watching && !visit.hidden && !isAbandonedRespondSetup(intent) && visit.departedFrom !== from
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
    const refresh = () => {
      const available = read() !== null;
      if (available) visit.departedFrom = null;
      setAvailableVisit(available ? visit : null);
      setFailure(previous => available || previous?.from !== currentLocation() ? null : previous);
    };
    const traverse = () => {
      visit.departedFrom = null;
      setFailure(null);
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
    window.addEventListener('popstate', traverse);
    window.addEventListener('hashchange', refresh);
    window.addEventListener('pagehide', hide);
    document.addEventListener('visibilitychange', refresh);
    refresh();
    return () => {
      visit.watching = false;
      unsubscribe();
      window.removeEventListener('focus', refresh);
      window.removeEventListener('pageshow', show);
      window.removeEventListener('popstate', traverse);
      window.removeEventListener('hashchange', refresh);
      window.removeEventListener('pagehide', hide);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [intent, read, setup, visit]);

  function depart(to: string, navigate: Navigate, allowOrdinary: boolean) {
    if (!setup || !intent || isAbandonedRespondSetup(intent)) {
      if (allowOrdinary) {
        setFailure(null);
        navigate(to);
      }
      return;
    }
    const location = currentLocation();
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
    const canContinue = () => {
      const auth = useAuthStore.getState();
      return !visit.hidden && document.visibilityState !== 'hidden' && currentLocation() === location
        && authSessionOwner() === owner && auth.isAuthenticated && auth.hydrated
        && auth.user?.id === accountId && auth.token === token;
    };
    const ordinary = () => {
      if (!canContinue()) {
        setFailure(null);
        return;
      }
      const abandoned = isAbandonedRespondSetup(intent) || abandonRespondSetup(setup.navigation, intent);
      setFailure(null);
      if (!canContinue()) return;
      if (abandoned) navigate(to);
      else setFailure({ visit, from: location, abandonFailed: true, ordinary });
    };
    setFailure({ visit, from: location, ordinary: allowOrdinary ? ordinary : undefined });
  }

  return {
    returnControl: intent && !isAbandonedRespondSetup(intent) && availableVisit === visit
      ? <RespondSetupReturn depart={navigate => depart(intent.scope.destination, navigate, false)} /> : null,
    notice: failure?.visit === visit && (
      <div className="fixed left-5 top-5 z-50 max-w-xs rounded-lg border border-amber-200 bg-white p-3 text-sm shadow-lg">
        <p role="status">{failure.abandonFailed
          ? 'Draft return could not be cleared. You can continue seller setup.'
          : 'Return to your response draft is unavailable.'}</p>
        {failure.ordinary && (
          <button type="button" className="mt-2 font-semibold text-[#3F51B5] underline" onClick={failure.ordinary}>
            Continue setup without draft return
          </button>
        )}
        <button type="button" className="mt-2 block underline" onClick={() => setFailure(null)}>Dismiss</button>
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
