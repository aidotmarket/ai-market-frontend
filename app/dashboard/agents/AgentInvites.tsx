'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  createInvite, getAttachments, getInvites, reverseAttachment, revokeInvite,
  type Attachment, type Failure, type Invite,
} from '@/api/provisional';
import {
  AgentSession, RequestFailure, UndoAttachment, button, card, field, focusHeading, formatDate, heading, plain,
  secondary, useClock, useSubmit,
} from '@/components/agents/AgentSession';

const path = '/dashboard/agents';
type Created = Awaited<ReturnType<typeof createInvite>>;

export default function AgentInvites() {
  return (
    <div className="mx-auto max-w-3xl space-y-5 text-sm leading-6 text-gray-700 [overflow-wrap:anywhere]">
      <AgentSession path={path}>
        {signal => <>
          <h1 className="text-2xl font-bold text-gray-900">AI agents</h1>
          <p>You need a verified buyer account to use AI agents here.</p>
          <Workspaces signal={signal} />
          <Invitations signal={signal} />
        </>}
      </AgentSession>
    </div>
  );
}

function useRows<T>(read: (signal: AbortSignal) => Promise<T[]>, signal: AbortSignal) {
  const [rows, setRows] = useState<T[]>();
  const [failure, setFailure] = useState<Failure>();
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (!active || signal.aborted) return;
      read(signal).then(items => {
        if (!signal.aborted) setRows(items);
      }).catch(error => {
        if (!signal.aborted) setFailure(error);
      });
    });
    return () => { active = false; };
  }, [read, signal, reload]);

  function refresh() {
    setRows(undefined);
    setFailure(undefined);
    setReload(previous => previous + 1);
  }
  return { rows, setRows, failure, setFailure, refresh };
}

const attachmentStatus: Record<string, string> = {
  active: 'Attached',
  reversed: 'Attachment undone',
  expired: 'Expired',
  revoked: 'Access revoked',
  purged: 'Deleted',
};

function Workspaces({ signal }: { signal: AbortSignal }) {
  const { rows, setRows, failure, setFailure, refresh } = useRows(getAttachments, signal);
  const { busy, submit } = useSubmit(signal);
  const [undoneId, setUndoneId] = useState<string>();

  async function undo(item: Attachment) {
    if (!rows || Date.now() >= Date.parse(item.until)) return;
    try {
      await reverseAttachment(item.id, signal);
      if (!signal.aborted) {
        setRows(rows.map(row => row.id === item.id ? { ...row, status: 'reversed' } : row));
        setUndoneId(item.id);
      }
    } catch (error) {
      if (!signal.aborted) setFailure(error as Failure);
    }
  }

  return (
    <section className={card}>
      <h2 className={heading}>Attached agent workspaces</h2>
      {failure ? <RequestFailure path={path} action="attachments" failure={failure} onReload={refresh} />
        : !rows ? <p role="status">Loading your workspaces…</p>
        : !rows.length ? <p>You haven’t attached any agent workspaces yet.</p>
        : <ul className="divide-y divide-gray-200">
          {rows.map(item => (
            <li className="space-y-3 py-4 last:pb-0" key={item.id}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <h3 className="font-semibold text-gray-900"><bdi>{plain(item.label, 'Research workspace')}</bdi></h3>
                {item.id === undoneId && item.status === 'reversed'
                  ? <h3 className="font-medium" tabIndex={-1} ref={focusHeading}>Attachment undone</h3>
                  : <span className="font-medium">{attachmentStatus[item.status]}</span>}
              </div>
              <p className="font-medium text-amber-900">Unverified AI agent content</p>
              <p>Attached {formatDate(item.attached)} · {item.organization ? 'Organization ' + item.organization : 'My account'}</p>
              {item.status === 'active' && <UndoAttachment until={item.until} busy={busy}
                onUndo={() => void submit(() => undo(item))} />}
            </li>
          ))}
        </ul>}
    </section>
  );
}

function Invitations({ signal }: { signal: AbortSignal }) {
  const { busy, submit } = useSubmit(signal);
  const { rows: invites, setRows: setInvites, failure, setFailure, refresh } = useRows(getInvites, signal);
  const [label, setLabel] = useState('');
  const [created, setCreated] = useState<Created>();
  const [pendingRevoke, setPendingRevoke] = useState<string>();
  const createButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const now = useClock();
  useLayoutEffect(() => {
    if (!created && restoreFocus.current) {
      createButton.current?.focus();
      restoreFocus.current = false;
    }
  }, [created]);
  useEffect(() => {
    if (created && now >= Date.parse(created.expires)) setCreated(undefined);
    if (pendingRevoke && invites?.some(item => item.id === pendingRevoke && now >= Date.parse(item.expires))) {
      setPendingRevoke(undefined);
    }
  }, [created, invites, now, pendingRevoke]);
  function failed(error: unknown) {
    if (signal.aborted) return;
    setCreated(undefined);
    setPendingRevoke(undefined);
    setFailure(error as Failure);
  }

  async function create() {
    if (!invites) return;
    const name = label.trim() || null;
    try {
      const result = await createInvite(name, signal);
      if (signal.aborted) return;
      setCreated(result);
      setLabel('');
      setInvites([{
        id: result.id, label: name, organization: null, created: new Date().toISOString(),
        expires: result.expires, used: null, revoked: null,
      }, ...invites]);
    } catch (failure) {
      failed(failure);
    }
  }

  async function revoke(item: Invite) {
    if (!invites || Date.now() >= Date.parse(item.expires)) return;
    try {
      const revoked = await revokeInvite(item.id, signal);
      if (signal.aborted) return;
      setInvites(invites.map(invite => invite.id === item.id ? { ...invite, revoked } : invite));
      setPendingRevoke(undefined);
      if (created?.id === item.id) setCreated(undefined);
    } catch (failure) {
      failed(failure);
    }
  }

  if (failure) return <div className={card}>
    <h2 className={heading}>Invitations unavailable</h2>
    <RequestFailure path={path} action="invitations" failure={failure} onReload={refresh} />
  </div>;
  if (!invites) return <p role="status">Loading your invitations…</p>;

  return (
    <>
      {created && now < Date.parse(created.expires) ? (
        <InviteToken token={created.token} expires={created.expires} onClose={() => {
          restoreFocus.current = true;
          setCreated(undefined);
        }} />
      ) : (
        <section className={card}>
          <h2 className={heading}>Invite your agent</h2>
          <p>Your agent can read the workspace. The invitation works once and expires in one hour.</p>
          <label className="block font-medium">
            Label (optional)
            <input className={field} maxLength={120} placeholder="Research assistant" value={label} disabled={busy}
              onChange={event => setLabel(event.target.value)} />
          </label>
          <p>Destination <strong>My account</strong></p>
          <button ref={createButton} className={button} disabled={busy || !!pendingRevoke} onClick={() => void submit(create)}>
            {busy ? 'Creating…' : 'Create invitation'}
          </button>
        </section>
      )}
      <section className={card}>
        <h2 className={heading}>Your invitations</h2>
        {!invites.length ? <p>You haven’t created any invitations yet.</p> : (
          <ul className="divide-y divide-gray-200">
            {invites.map(item => {
              const status = item.revoked ? 'Revoked' : item.used ? 'Used' : now >= Date.parse(item.expires) ? 'Expired' : 'Open';
              const name = plain(item.label, 'Agent invitation');
              return (
                <li className="space-y-3 py-4 last:pb-0" key={item.id}>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="font-semibold text-gray-900"><bdi>{name}</bdi></h3>
                      <p><bdi>{item.organization ? 'Organization ' + item.organization : 'My account'}</bdi> · Read the workspace</p>
                      <p className="text-gray-600">Expires {formatDate(item.expires)}</p>
                    </div>
                    <span className={status === 'Open' ? 'font-medium text-green-800' : 'font-medium text-gray-600'}>{status}</span>
                  </div>
                  {status === 'Open' && created?.id !== item.id &&
                    <p>You can’t see this code again. If you didn’t copy it, revoke this invitation and create a new one.</p>}
                  {status === 'Open' && (pendingRevoke === item.id ? (
                    <div className="space-y-3">
                      <p>Revoke this invitation? Your agent won’t be able to use it.</p>
                      <div className="flex flex-wrap gap-3">
                        <button className={button} disabled={busy} onClick={() => void submit(() => revoke(item))}>
                          {busy ? 'Revoking…' : 'Confirm revoke'}
                        </button>
                        <button className={secondary} disabled={busy} onClick={() => setPendingRevoke(undefined)}>Cancel</button>
                      </div>
                    </div>
                  ) : <button className={secondary} disabled={busy} aria-label={'Revoke invitation for ' + name}
                    onClick={() => setPendingRevoke(item.id)}>Revoke</button>)}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}

function InviteToken({ token, expires, onClose }: { token: string; expires: string; onClose: () => void }) {
  const [message, setMessage] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(token);
      setMessage('Copied.');
    } catch {
      setMessage('Select the code and copy it manually.');
    }
  }
  return (
    <section className={card}>
      <h2 className={heading} tabIndex={-1} ref={focusHeading}>Your invitation code</h2>
      <p className="text-amber-900">Copy this code now. You can’t see it again after you close it or leave this page.</p>
      <p>Share it only with your agent. It expires {formatDate(expires)}.</p>
      <code className="block select-all rounded-lg bg-gray-100 p-3 text-gray-900" dir="ltr"
        data-replay-exclude="true" data-sentry-mask="true" data-allai-exclude="true">{token}</code>
      <div className="flex flex-wrap gap-3">
        <button className={button} onClick={copy}>Copy code</button>
        <button className={secondary} onClick={onClose}>Close code</button>
      </div>
      <p role="status">{message}</p>
    </section>
  );
}
