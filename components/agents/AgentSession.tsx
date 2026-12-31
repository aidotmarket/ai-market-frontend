'use client';

import Link from 'next/link';
import { useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { authSessionOwner, installAuthSessionOwnerSignals, subscribeAuthSessionOwner } from '@/lib/auth-session-owner';
import { useAuthStore } from '@/store/auth';
import type { Failure } from '@/api/provisional';
import { agentSessionId } from '@/api/provisional-request';

export const card = 'space-y-4 rounded-xl border border-gray-200 bg-white p-5 sm:p-6';
export const button = 'inline-flex min-h-11 items-center justify-center rounded-lg bg-[#3F51B5] px-4 py-2 text-sm font-semibold text-white hover:bg-[#3545a0] disabled:opacity-50';
export const secondary = 'min-h-11 rounded-lg border border-gray-300 px-4 py-2 text-sm font-semibold text-[#3F51B5] hover:bg-indigo-50 disabled:opacity-50';
export const field = 'mt-2 block min-h-11 w-full rounded-lg border border-gray-400 bg-white px-3 py-2 text-base font-normal text-gray-900';
export const heading = 'text-xl font-semibold text-gray-900';

const dateFormat = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' });
export const formatDate = (date: string) => dateFormat.format(new Date(date));

export function inertText(value: string) {
  return value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').trim();
}

export function plain(value: string | null | undefined, fallback: string) {
  const clean = inertText(value ?? '');
  if (!clean) return fallback;
  const segments = new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(clean);
  let result = '';
  for (const { segment } of segments) {
    if (result.length + segment.length > 160) return result + '…';
    result += segment;
  }
  return result;
}

export function focusHeading(node: HTMLHeadingElement | null) {
  node?.focus();
}

export function SignInAgain({ path, verification = false, children }: {
  path: string; verification?: boolean; children?: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="space-y-3">
      <p role="alert">{children ?? (verification
        ? 'Check your inbox and open the email verification link we sent you. Once you’ve verified your email, sign in again.'
        : 'Please sign in again to continue. Signing in again clears this page’s confirmation.')}</p>
      <button className={button} disabled={busy} onClick={() => {
        setBusy(true);
        void useAuthStore.getState().logout().catch(() => {}).finally(() => {
          window.location.assign('/login?redirect=' + encodeURIComponent(path));
        });
      }}>Sign in again</button>
    </div>
  );
}

export function WorkspaceLink() {
  return <Link prefetch={false} className="text-[#3F51B5] underline" href="/dashboard/agents">Attached agent workspaces</Link>;
}

export function RequestFailure({ failure, path, action, onReload, approval, mayBeAttached }: {
  failure: Failure;
  path: string;
  action: 'review' | 'confirm' | 'undo' | 'attachments' | 'invitations';
  onReload?: () => void;
  approval?: boolean;
  mayBeAttached?: boolean;
}) {
  const workspace = action === 'confirm' || action === 'undo';
  const refused = failure !== 'unknown' && failure !== 'error';
  const message = {
    unavailable: 'For your security, you must have signed in within the last 15 minutes with the right account.',
    'sign-in': 'Please sign in again to continue.',
    'rate-limited': 'Too many attempts, try again later.',
    offline: 'This service is not available right now.',
    unknown: 'We couldn’t tell whether your request went through.',
    error: workspace ? 'We couldn’t send your request. Please try again.' : 'We couldn’t load your ' + action + '. Please try again.',
  }[failure];
  const text = <>
    {action === 'confirm' && refused && !mayBeAttached && 'Nothing was attached. The review may have changed or ended. '}
    {approval && failure === 'unavailable' &&
      'The approval code may be wrong or may have expired. Ask your agent for a new review link. '}
    {message}
    {action === 'undo' && (failure === 'unavailable' || failure === 'sign-in') &&
      ' After signing in again, you can find the workspace on your dashboard.'}
  </>;
  return (
    <div className="space-y-3">
      {failure === 'sign-in' || failure === 'unavailable'
        ? <SignInAgain path={path}>{text}</SignInAgain>
        : <p role="alert">{text}</p>}
      {mayBeAttached && <p>The workspace may already be attached. Check <WorkspaceLink /> before taking another action.</p>}
      {workspace && !mayBeAttached && <p>Check <WorkspaceLink /> before taking another action.</p>}
      {failure === 'unknown' && !workspace && <p>Reload the list to check before taking another action.</p>}
      {onReload && failure !== 'sign-in' && <button className={secondary} onClick={onReload}>
        {action === 'review' || action === 'confirm' ? 'Load review again' : 'Reload ' + action}
      </button>}
    </div>
  );
}

export function UndoAttachment({ until, busy, onUndo }: { until: string; busy: boolean; onUndo: () => void }) {
  const now = useClock();
  const [confirm, setConfirm] = useState(false);
  if (now >= Date.parse(until)) return <p>The time to undo this attachment has passed.</p>;
  return (
    <div className="space-y-3 border-t border-gray-200 pt-4">
      <p>You can undo this attachment until {formatDate(until)}.</p>
      {confirm ? <>
        <p>Remove the workspace from this account? The agent’s earlier access will stay closed.</p>
        <div className="flex flex-wrap gap-3">
          <button className={button} disabled={busy} onClick={onUndo}>{busy ? 'Removing…' : 'Confirm undo'}</button>
          <button className={secondary} disabled={busy} onClick={() => setConfirm(false)}>Cancel</button>
        </div>
      </> : <button className={secondary} disabled={busy} onClick={() => setConfirm(true)}>Undo attachment</button>}
    </div>
  );
}

type SessionProps = {
  path: string;
  children: (signal: AbortSignal) => ReactNode;
};

// A visit owns the entire subtree, including secrets and in-flight work.
// Discard it on logout, account changes, navigation and browser restoration.
export function AgentSession({ path, children }: SessionProps) {
  const { hydrated, isLoading, user, token, isAuthenticated } = useAuthStore();
  const owner = useSyncExternalStore(subscribeAuthSessionOwner, authSessionOwner, authSessionOwner);
  useLayoutEffect(installAuthSessionOwnerSignals, []);
  if (!hydrated || isLoading) return <p role="status">Loading your account…</p>;
  if (!user || !token || !isAuthenticated) {
    return <a className={button} href={'/login?redirect=' + encodeURIComponent(path)}>Sign in to continue</a>;
  }
  if (!user.email_verified_at) {
    return <div className={card}>
      <h1 className={heading}>Verify your email</h1>
      <SignInAgain path={path} verification />
    </div>;
  }
  const sessionId = agentSessionId(token, user.id);
  if (!sessionId) return <SignInAgain path={path} />;
  return <Visit key={JSON.stringify([path, user.id, owner, sessionId])} userId={user.id} sessionId={sessionId}>
    {children}
  </Visit>;
}

function Visit({ children, userId, sessionId }: Pick<SessionProps, 'children'> & { userId: string; sessionId: string }) {
  const [controller, setController] = useState<AbortController>();
  const [generation, setGeneration] = useState(0);
  useLayoutEffect(() => {
    const visit = new AbortController();
    setController(visit);
    const hide = () => {
      visit.abort();
      setController(undefined);
    };
    // Abort immediately, even if React batches several credential changes.
    const unsubscribe = useAuthStore.subscribe(({ token, user }) => {
      if (visit.signal.aborted) return;
      if (!token || user?.id !== userId || agentSessionId(token, userId) !== sessionId) {
        hide();
        // A batched return to the same session leaves the Visit key unchanged.
        setGeneration(previous => previous + 1);
      }
    });
    window.addEventListener('pagehide', hide);
    return () => {
      unsubscribe();
      visit.abort();
      window.removeEventListener('pagehide', hide);
    };
  }, [userId, sessionId, generation]);
  return controller ? children(controller.signal) : null;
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

export function useClock(enabled = true) {
  const [now, setNow] = useState(() => Date.now());
  useLayoutEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [enabled]);
  return now;
}
