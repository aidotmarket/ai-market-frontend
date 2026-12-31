'use client';

import { useEffect, useState } from 'react';
import { createInvite, getInvites, revokeInvite, type Invite } from '@/api/provisional';
import {
  AgentSession, Destination, SignInAgain, button, card, field, formatDate, heading, plain,
  secondary, useClock, useSubmit,
} from '@/components/agents/AgentSession';
import type { User } from '@/types';

const path = '/dashboard/agents';
type Created = Awaited<ReturnType<typeof createInvite>>;

export default function AgentInvites() {
  return (
    <div className="mx-auto max-w-3xl space-y-5 text-sm leading-6 text-gray-700 [overflow-wrap:anywhere]">
      <AgentSession path={path}>
        {(signal, user) => <Invitations signal={signal} user={user} />}
      </AgentSession>
    </div>
  );
}

function Invitations({ signal, user }: { signal: AbortSignal; user: User }) {
  const { busy, submit } = useSubmit(signal);
  const [invites, setInvites] = useState<Invite[]>();
  const [error, setError] = useState('');
  const [signIn, setSignIn] = useState(false);
  const [label, setLabel] = useState('');
  const [organization, setOrganization] = useState('');
  const [created, setCreated] = useState<Created>();
  const [pendingRevoke, setPendingRevoke] = useState<string>();
  const now = useClock();
  useEffect(() => {
    if (created && now >= Date.parse(created.expires)) setCreated(undefined);
  }, [created, now]);
  const organizations = Array.isArray(user.organizations) ? user.organizations.filter(org =>
    org?.current_user_role === 'admin' && typeof org.id === 'string' && /^[a-zA-Z0-9_-]+$/.test(org.id) &&
    typeof org.name === 'string' && org.name.trim()
  ) : [];

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (!active || signal.aborted) return;
      getInvites(signal).then(items => {
        if (!signal.aborted) setInvites(items);
      }).catch(failure => {
        if (signal.aborted) return;
        if (failure === 'sign-in' || failure === 'recent') setSignIn(true);
        else setError('We couldn’t load your invitations.');
      });
    });
    return () => { active = false; };
  }, [signal]);

  function failed(failure: unknown) {
    if (signal.aborted) return;
    if (failure === 'recent' || failure === 'sign-in') setSignIn(true);
    else setError('We couldn’t tell whether your request went through. Reload your invitations to check.');
  }

  async function create() {
    if (!invites || (organization && !organizations.some(org => org.id === organization))) return;
    const name = label.trim() || null;
    try {
      const result = await createInvite(name, organization || null, signal);
      if (signal.aborted) return;
      setCreated(result);
      setLabel('');
      setOrganization('');
      setInvites([{
        id: result.id, label: name, organization: organization || null, created: new Date().toISOString(),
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

  if (signIn) return <SignInAgain path={path} />;
  if (error) return <div className={card}>
    <p role="alert">{error}</p>
    <button className={button} onClick={() => window.location.reload()}>Reload invitations</button>
  </div>;
  if (!invites) return <p role="status">Loading your invitations…</p>;

  return (
    <>
      <h1 className="text-2xl font-bold text-gray-900">AI agents</h1>
      {created && now < Date.parse(created.expires) ? (
        <InviteToken token={created.token} expires={created.expires} onClose={() => setCreated(undefined)} />
      ) : (
        <section className={card}>
          <h2 className={heading}>Invite your agent</h2>
          <p>Your agent can read the workspace. The invitation works once and expires in one hour.</p>
          <label className="block font-medium">
            Label (optional)
            <input className={field} placeholder="Research assistant" value={label} disabled={busy}
              onChange={event => setLabel(event.target.value)} />
          </label>
          <Destination organizations={organizations} selected={organization} disabled={busy} onChange={setOrganization} />
          <button className={button} disabled={busy || !!pendingRevoke} onClick={() => void submit(create)}>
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
              const org = organizations.find(entry => entry.id === item.organization);
              const name = plain(item.label, 'Agent invitation');
              return (
                <li className="space-y-3 py-4 last:pb-0" key={item.id}>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="font-semibold text-gray-900"><bdi>{name}</bdi></h3>
                      <p><bdi>{item.organization ? plain(org?.name, 'Organization') : 'My account'}</bdi> · Read the workspace</p>
                      <p className="text-gray-600">Expires {formatDate(item.expires)}</p>
                    </div>
                    <span className={status === 'Open' ? 'font-medium text-green-800' : 'font-medium text-gray-600'}>{status}</span>
                  </div>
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
      <h2 className={heading}>Your invitation code</h2>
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
