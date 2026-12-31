'use client';

import { useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { authSessionOwner, installAuthSessionOwnerSignals, subscribeAuthSessionOwner } from '@/lib/auth-session-owner';
import { useSessionGeneration } from '@/hooks/useSessionGeneration';
import { useAuthStore } from '@/store/auth';
import type { User } from '@/types';

export const card = 'space-y-4 rounded-xl border border-gray-200 bg-white p-5 sm:p-6';
export const button = 'inline-flex min-h-11 items-center justify-center rounded-lg bg-[#3F51B5] px-4 py-2 text-sm font-semibold text-white hover:bg-[#3545a0] disabled:opacity-50';
export const secondary = 'min-h-11 rounded-lg border border-gray-300 px-4 py-2 text-sm font-semibold text-[#3F51B5] hover:bg-indigo-50 disabled:opacity-50';
export const field = 'mt-2 block min-h-11 w-full rounded-lg border border-gray-400 bg-white px-3 py-2 text-base font-normal text-gray-900';
export const heading = 'text-xl font-semibold text-gray-900';

const dateFormat = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' });
export const formatDate = (date: string) => dateFormat.format(new Date(date));

export function plain(value: string | null | undefined, fallback: string) {
  const clean = value?.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').trim();
  if (!clean) return fallback;
  const segments = new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(clean);
  let result = '';
  for (const { segment } of segments) {
    if (result.length + segment.length > 160) return result + '…';
    result += segment;
  }
  return result;
}

export function Destination({ organizations, selected, onChange, disabled }: {
  organizations: { id: string; name: string }[];
  selected: string;
  onChange: (id: string) => void;
  disabled: boolean;
}) {
  return (
    <label className="block font-medium">
      Destination
      <select className={field} disabled={disabled} value={selected} onChange={event => onChange(event.target.value)}>
        <option value="">My account</option>
        {organizations.map(org => <option key={org.id} value={org.id}>{plain(org.name, 'Organization')}</option>)}
      </select>
    </label>
  );
}

export function SignInAgain({ path, verification = false }: { path: string; verification?: boolean }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className={card}>
      <p role="alert">{verification
        ? 'Check your inbox and open the email verification link we sent you. Once you’ve verified your email, sign in again.'
        : 'Please sign in again to continue. Signing in again clears this page’s confirmation.'}</p>
      <button className={button} disabled={busy} onClick={() => {
        setBusy(true);
        void useAuthStore.getState().logout().catch(() => {}).finally(() => {
          window.location.assign('/login?redirect=' + encodeURIComponent(path));
        });
      }}>Sign in again</button>
    </div>
  );
}

type SessionProps = {
  path: string;
  children: (signal: AbortSignal, user: User) => ReactNode;
};

// A visit owns the entire subtree, including secrets and in-flight work.
// Discard it on logout, account changes, navigation and browser restoration.
export function AgentSession({ path, children }: SessionProps) {
  const { hydrated, isLoading, user, token, isAuthenticated } = useAuthStore();
  const generation = useSessionGeneration(token);
  const owner = useSyncExternalStore(subscribeAuthSessionOwner, authSessionOwner, authSessionOwner);
  useLayoutEffect(installAuthSessionOwnerSignals, []);
  if (!hydrated || isLoading) return <p role="status">Loading your account…</p>;
  if (!user || !token || !isAuthenticated) {
    return <a className={button} href={'/login?redirect=' + encodeURIComponent(path)}>Sign in to continue</a>;
  }
  if (!user.email_verified_at) {
    return <SignInAgain path={path} verification />;
  }
  return <Visit key={path + ':' + user.id + ':' + generation + ':' + owner} user={user}>{children}</Visit>;
}

function Visit({ user, children }: Pick<SessionProps, 'children'> & { user: User }) {
  const [controller, setController] = useState<AbortController>();
  useLayoutEffect(() => {
    const visit = new AbortController();
    setController(visit);
    const hide = () => {
      visit.abort();
      setController(undefined);
    };
    window.addEventListener('pagehide', hide);
    return () => {
      visit.abort();
      window.removeEventListener('pagehide', hide);
    };
  }, []);
  return controller ? children(controller.signal, user) : null;
}

// A synchronous lock also covers two clicks before React commits disabled controls.
export function useSubmit(signal: AbortSignal) {
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  async function submit(action: () => Promise<void>) {
    if (lock.current || signal.aborted) return;
    lock.current = true;
    setBusy(true);
    try {
      await action();
    } finally {
      lock.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }
  return { busy, submit };
}

export function useClock() {
  const [now, setNow] = useState(() => Date.now());
  useLayoutEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
