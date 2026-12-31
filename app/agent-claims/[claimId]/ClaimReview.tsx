'use client';

import { useCallback, useEffect, useState } from 'react';
import { confirmReview, getReview, reverseAttachment, type Review } from '@/api/provisional';
import {
  AgentSession, Destination, SignInAgain, button, card, field, formatDate, heading, plain,
  secondary, useClock, useSubmit,
} from '@/components/agents/AgentSession';
import { LISTING_UUID } from '@/lib/listing-http-status';

type Receipt = { id: string; until: string; destination: string };
type View =
  | { kind: 'loading' | 'unavailable' | 'error' | 'sign-in' | 'unknown' | 'reversed' }
  | { kind: 'review'; summary: Review; changed: boolean }
  | { kind: 'attached'; receipt: Receipt };

export default function ClaimReview({ claimId }: { claimId: string }) {
  const path = '/agent-claims/' + claimId;
  return (
    <main className="min-h-screen bg-gray-50 px-4 py-10 sm:py-16">
      <div className="mx-auto max-w-2xl space-y-5 text-sm leading-6 text-gray-700 [overflow-wrap:anywhere]">
        <AgentSession path={path}>
          {signal => <Claim claimId={claimId} path={path} signal={signal} />}
        </AgentSession>
      </div>
    </main>
  );
}

function Claim({ claimId, path, signal }: { claimId: string; path: string; signal: AbortSignal }) {
  const [view, setView] = useState<View>({ kind: 'loading' });
  const [ticket, setTicket] = useState('');
  const [revision, setRevision] = useState(0);
  const { busy, submit } = useSubmit(signal);

  const load = useCallback(async (code: string, changed = false) => {
    setRevision(previous => previous + 1);
    setView({ kind: 'loading' });
    setTicket(code);
    try {
      const summary = await getReview(claimId, code, signal);
      if (!signal.aborted) setView({ kind: 'review', summary, changed });
    } catch (failure) {
      if (signal.aborted) return;
      if (failure === 'unavailable') {
        setTicket('');
        setView({ kind: 'unavailable' });
      } else {
        setView({ kind: failure === 'sign-in' || failure === 'recent' ? 'sign-in' : 'error' });
      }
    }
  }, [claimId, signal]);

  useEffect(() => {
    // Defer the initial read until the visit survives Strict Mode's effect probe.
    let active = true;
    queueMicrotask(() => { if (active && !signal.aborted) void load(''); });
    return () => { active = false; };
  }, [load, signal]);

  async function attach(summary: Review, organization: string) {
    try {
      const result = await confirmReview(claimId, summary, organization || null, ticket, signal);
      if (signal.aborted) return;
      setTicket('');
      const org = summary.organizations.find(item => item.id === organization);
      setView({ kind: 'attached', receipt: { ...result, destination: org ? plain(org.name, 'Organization') : 'My account' } });
    } catch (failure) {
      if (signal.aborted) return;
      if (failure === 'changed') return load(ticket, true);
      if (failure === 'unavailable') setTicket('');
      if (failure === 'recent' || failure === 'sign-in') setView({ kind: 'sign-in' });
      else setView({ kind: failure === 'unavailable' ? 'unavailable' : 'unknown' });
    }
  }

  async function undo(receipt: Receipt) {
    if (Date.now() >= Date.parse(receipt.until)) return;
    try {
      await reverseAttachment(receipt.id, signal);
      if (!signal.aborted) setView({ kind: 'reversed' });
    } catch (failure) {
      if (signal.aborted) return;
      setView({ kind: failure === 'recent' || failure === 'sign-in' ? 'sign-in' : 'unknown' });
    }
  }

  switch (view.kind) {
    case 'loading': return <p role="status">Loading your review…</p>;
    case 'sign-in': return <SignInAgain path={path} />;
    case 'unavailable': return <ClaimCode onCheck={code => void load(code)} />;
    case 'review': return <Summary key={revision} summary={view.summary} changed={view.changed} busy={busy}
      onAttach={org => void submit(() => attach(view.summary, org))} />;
    case 'attached': return <Attached receipt={view.receipt} busy={busy}
      onUndo={() => void submit(() => undo(view.receipt))} />;
    case 'reversed': return <div className={card} role="status">
      <h1 className={heading}>Workspace removed</h1>
      <p>The workspace is no longer attached. The agent’s earlier access stays closed.</p>
    </div>;
    default: return <div className={card}>
      <p role="alert">{view.kind === 'unknown'
        ? 'We couldn’t tell whether your request went through. Load the review again to check before taking another action.'
        : 'We couldn’t load the review. Please try again.'}</p>
      <button className={button} disabled={busy} onClick={() => void load(ticket)}>Load review again</button>
    </div>;
  }
}

function ClaimCode({ onCheck }: { onCheck: (code: string) => void }) {
  const [code, setCode] = useState('');
  const valid = /^[!-~]+$/.test(code.trim());
  return (
    <div className={card}>
      <h1 className={heading}>This review is unavailable</h1>
      <p>Check that you’re signed in to the right account. If you have a claim code, enter it below.</p>
      <label className="block font-medium">
        I have a claim code
        <input className={field} type="password" autoComplete="off" spellCheck={false} value={code}
          data-replay-exclude="true" data-sentry-mask="true" data-allai-exclude="true"
          onChange={event => setCode(event.target.value)} />
      </label>
      <button className={button} disabled={!valid} onClick={() => onCheck(code.trim())}>Check code</button>
    </div>
  );
}

function Listing({ listing }: { listing: Review['listings'][number] }) {
  const slug = listing.slug;
  const ref = slug && /^[a-z0-9][a-z0-9-]{0,199}$/i.test(slug) ? slug : LISTING_UUID.test(listing.id) ? listing.id : null;
  const title = plain(listing.title, 'Saved listing');
  return <bdi>{ref ? <a className="text-[#3F51B5] underline" href={'/listings/' + ref} rel="noreferrer">{title}</a> : title}</bdi>;
}

function Summary({ summary, changed, busy, onAttach }: {
  summary: Review; changed: boolean; busy: boolean; onAttach: (organization: string) => void;
}) {
  const [organization, setOrganization] = useState('');
  const [accepted, setAccepted] = useState(false);
  return (
    <>
      <h1 className="text-2xl font-bold text-gray-900">Review a research workspace</h1>
      {changed && <p role="alert">This review has changed. Please read it again and confirm the new details.</p>}
      <aside className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-amber-950">
        <h2 className="font-semibold">Unverified AI agent content</h2>
        <p>This information may be wrong or hostile. Check it carefully before attaching the workspace.</p>
      </aside>
      <section className={card}>
        <h2 className={heading}><bdi>{plain(summary.label, 'Research workspace')}</bdi></h2>
        <dl className="grid gap-3 sm:grid-cols-2">
          <div><dt className="text-gray-600">Created</dt><dd>{formatDate(summary.created)}</dd></div>
          <div><dt className="text-gray-600">Review ends</dt><dd>{formatDate(summary.expires)}</dd></div>
          <div><dt className="text-gray-600">Saved listings</dt><dd className="font-semibold">{summary.saved}</dd></div>
          <div><dt className="text-gray-600">Conversation threads</dt><dd className="font-semibold">{summary.threads}</dd></div>
        </dl>
        <div className="border-t border-gray-200 pt-4">
          <h3 className="font-semibold">Listings</h3>
          {summary.listings.length ? <ul className="list-disc space-y-1 pl-5">
            {summary.listings.map((item, index) => <li key={index}><Listing listing={item} /></li>)}
          </ul> : <p>No listings to show.</p>}
        </div>
        <div>
          <h3 className="font-semibold">Sellers</h3>
          {summary.sellers.length ? <ul className="list-disc space-y-1 pl-5">
            {summary.sellers.map((name, index) => <li key={index}><bdi>{plain(name, 'Seller')}</bdi></li>)}
          </ul> : <p>No sellers to show.</p>}
        </div>
      </section>
      <section className={card}>
        <h2 className={heading}>Attach this workspace</h2>
        <p>Only unpaid research history will be imported. Payment details are not shown here.</p>
        <Destination organizations={summary.organizations} selected={organization} disabled={busy}
          onChange={id => { setOrganization(id); setAccepted(false); }} />
        <label className="flex items-start gap-3">
          <input type="checkbox" className="mt-1 size-5 shrink-0 accent-[#3F51B5]" checked={accepted}
            disabled={busy} onChange={event => setAccepted(event.target.checked)} />
          I understand this content comes from an unverified AI agent and may be wrong or hostile.
        </label>
        <button className={button} disabled={!accepted || busy} onClick={() => onAttach(organization)}>
          {busy ? 'Attaching…' : 'Attach workspace'}
        </button>
      </section>
    </>
  );
}

function Attached({ receipt, busy, onUndo }: { receipt: Receipt; busy: boolean; onUndo: () => void }) {
  const now = useClock();
  const [confirm, setConfirm] = useState(false);
  return (
    <section className={card}>
      <h1 className={heading}>Workspace attached</h1>
      <p>Attached to <strong><bdi>{receipt.destination}</bdi></strong>.</p>
      <p>The agent’s earlier access has ended. It needs your permission to access the workspace again.</p>
      <p className="text-amber-900">Content from an unverified AI agent may be wrong or hostile.</p>
      {now >= Date.parse(receipt.until) ? <p>The time to undo this attachment has passed.</p> : (
        <div className="space-y-3 border-t border-gray-200 pt-4">
          <p>You can undo this attachment until {formatDate(receipt.until)}.</p>
          {confirm ? <>
            <p>Remove the workspace from this account? The agent’s earlier access will stay closed.</p>
            <div className="flex flex-wrap gap-3">
              <button className={button} disabled={busy} onClick={onUndo}>{busy ? 'Removing…' : 'Confirm undo'}</button>
              <button className={secondary} disabled={busy} onClick={() => setConfirm(false)}>Cancel</button>
            </div>
          </> : <button className={secondary} onClick={() => setConfirm(true)}>Undo attachment</button>}
        </div>
      )}
    </section>
  );
}
