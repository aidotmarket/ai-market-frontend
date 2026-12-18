'use client';

import { useCallback, useContext, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import { authSessionOwner, subscribeAuthSessionOwner } from '@/lib/auth-session-owner';
import { openRespondCheckpoint, prepareRespondSetup, RespondContinuity } from '@/lib/continuity/respond';
import { useAuthStore } from '@/store/auth';

export function useRespondSetupReturn(path: '/dashboard' | '/dashboard/settings') {
  const admission = useContext(RespondContinuity);
  const setup = admission?.sellerSetup;
  const intent = setup?.intent;
  const token = useAuthStore(state => state.token);
  const accountId = useAuthStore(state => state.user?.id);
  const owner = useSyncExternalStore(subscribeAuthSessionOwner, authSessionOwner, authSessionOwner);
  const [available, setAvailable] = useState(false);
  const mounted = useRef(false);
  const setupVisit = useRef(false);

  const read = useCallback(() => {
    if (!mounted.current || !admission || !intent || !token || accountId !== intent.accountId
      || owner !== admission.authOwner) return null;
    const route = () => window.location.pathname + window.location.hash;
    const from = route();
    const current = () => {
      const auth = useAuthStore.getState();
      return mounted.current && document.visibilityState !== 'hidden'
        && window.location.pathname === path && !window.location.search && route() === from
        && authSessionOwner() === admission.authOwner && auth.hydrated && auth.isAuthenticated
        && auth.user?.id === intent.accountId && auth.token === token;
    };
    if (!current()) return null;
    const opened = openRespondCheckpoint(admission, intent.accountId, current, from);
    if (opened.status !== 'ready') return null;
    opened.checkpoint.release();
    return current() ? from : null;
  }, [accountId, admission, intent, owner, path, token]);

  useLayoutEffect(() => {
    if (!intent || !setup) return;
    setupVisit.current = true;
    mounted.current = true;
    const refresh = () => setAvailable(Boolean(read()));
    const hide = () => {
      mounted.current = false;
      setAvailable(false);
    };
    let unsubscribe: () => void;
    try {
      unsubscribe = setup.navigation.subscribe(refresh);
    } catch {
      hide();
      return;
    }
    const events = ['focus', 'pageshow', 'popstate', 'hashchange'] as const;
    events.forEach(event => window.addEventListener(event, refresh));
    window.addEventListener('pagehide', hide);
    document.addEventListener('visibilitychange', refresh);
    refresh();
    return () => {
      mounted.current = false;
      unsubscribe();
      events.forEach(event => window.removeEventListener(event, refresh));
      window.removeEventListener('pagehide', hide);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [intent, read, setup]);

  function depart(navigate: (path: string) => void, security = false) {
    const from = read();
    const to = security ? '/dashboard/settings#security' : intent?.scope.destination;
    if (!setup || !intent || !from || !to || !prepareRespondSetup(setup.navigation, intent, from, to) || read() !== from) {
      setAvailable(false);
      return;
    }
    mounted.current = false;
    setAvailable(false);
    navigate(to);
  }

  return {
    returnControl: intent && available ? <RespondSetupReturn depart={depart} /> : null,
    openCompanySecurity() {
      if (setupVisit.current) depart(href => window.location.assign(href), true);
      else window.location.assign('/dashboard/settings#security');
    },
  };
}

function RespondSetupReturn({ depart }: { depart: (navigate: (path: string) => void) => void }) {
  const router = useRouter();
  return (
    <button type="button" className="mb-4 text-sm text-[#3F51B5] underline" onClick={() => depart(href => router.push(href))}>
      Return to your response draft
    </button>
  );
}
