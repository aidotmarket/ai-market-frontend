'use client';

import { useCallback, useEffect, useState } from 'react';
import { approvalCode, confirmReview, getReview, reverseAttachment, type Failure, type Review } from '@/api/provisional';
import {
  AgentSession, RequestFailure, UndoAttachment, WorkspaceLink, button, card, field, focusHeading, formatDate, heading, plain,
  useSubmit,
} from '@/components/agents/AgentSession';
import { LISTING_UUID } from '@/lib/listing-http-status';

type Receipt = { id: string; until: string; destination: string };
type View =
  | { kind: 'loading' | 'reversed' }
  | { kind: 'failed'; failure: Failure; action: 'review' | 'confirm' | 'undo' }
  | { kind: 'review'; summary: Review }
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
  const [mayBeAttached, setMayBeAttached] = useState(false);
  const { busy, submit } = useSubmit(signal);

  const load = useCallback(async (code: string) => {
    setView({ kind: 'loading' });
    setTicket(code);
    try {
      const summary = await getReview(claimId, code, signal);
      if (signal.aborted) return;
      setMayBeAttached(false);
      setView({ kind: 'review', summary });
    } catch (failure) {
      if (signal.aborted) return;
      if (failure === 'unavailable') setTicket('');
      setView({ kind: 'failed', failure: failure as Failure, action: 'review' });
    }
  }, [claimId, signal]);

  useEffect(() => {
    // Defer the initial read until the visit survives Strict Mode's effect probe.
    let active = true;
    queueMicrotask(() => { if (active && !signal.aborted) void load(''); });
    return () => { active = false; };
  }, [load, signal]);

  async function attach(summary: Review, assertion: string) {
    try {
      const result = await confirmReview(claimId, summary, ticket, assertion, signal);
      if (signal.aborted) return;
      setTicket('');
      setMayBeAttached(false);
      setView({ kind: 'attached', receipt: { ...result, destination: destinationName(summary) } });
    } catch (failure) {
      if (signal.aborted) return;
      if (failure === 'unknown') setMayBeAttached(true);
      setView({ kind: 'failed', failure: failure as Failure, action: 'confirm' });
    }
  }

  async function undo(receipt: Receipt) {
    if (Date.now() >= Date.parse(receipt.until)) return;
    try {
      await reverseAttachment(receipt.id, signal);
      if (!signal.aborted) setView({ kind: 'reversed' });
    } catch (failure) {
      if (signal.aborted) return;
      setView({ kind: 'failed', failure: failure as Failure, action: 'undo' });
    }
  }

  switch (view.kind) {
    case 'loading': return <p role="status">Loading your review…</p>;
    case 'failed': {
      const approval = view.action === 'confirm' && !ticket;
      return <div className={card}>
        <h1 className={heading}>{view.action === 'confirm' ? 'Attachment could not be confirmed'
          : view.action === 'undo' ? 'Undo could not be confirmed'
          : view.failure === 'unavailable' ? 'This review is unavailable' : 'Review could not be loaded'}</h1>
        <RequestFailure path={path} action={view.action} failure={view.failure}
          approval={approval} mayBeAttached={mayBeAttached}
          onReload={view.action !== 'undo' && (view.action === 'confirm' || view.failure !== 'unavailable')
            ? () => void load(ticket) : undefined} />
        {view.failure === 'unavailable' && view.action !== 'undo' && !approval &&
          <ClaimCode onCheck={code => void load(code)} />}
      </div>;
    }
    case 'review': return <Summary summary={view.summary} busy={busy} needsApproval={!ticket}
      onAttach={assertion => void submit(() => attach(view.summary, assertion))} />;
    case 'attached': return <Attached receipt={view.receipt} busy={busy}
      onUndo={() => void submit(() => undo(view.receipt))} />;
    case 'reversed': return <div className={card}>
      <h1 className={heading} tabIndex={-1} ref={focusHeading}>Workspace removed</h1>
      <p>The workspace is no longer attached. The agent’s earlier access stays closed.</p>
    </div>;
  }
}

function CodeInput({ value, onChange, disabled, required }: {
  value: string; onChange: (value: string) => void; disabled?: boolean; required?: boolean;
}) {
  return <input className={field + ' [-webkit-text-security:disc]'} type="text" autoComplete="one-time-code"
    autoCapitalize="none" autoCorrect="off" spellCheck={false} value={value} required={required} disabled={disabled}
    data-replay-exclude="true" data-sentry-mask="true" data-allai-exclude="true"
    onChange={event => onChange(event.target.value)} />;
}

function ClaimCode({ onCheck }: { onCheck: (code: string) => void }) {
  const [code, setCode] = useState('');
  const valid = /^[A-Za-z0-9_-]{43}$/.test(code.trim());
  return (
    <div className="space-y-3">
      <label className="block font-medium">
        I have a claim code
        <CodeInput value={code} onChange={setCode} />
      </label>
      <button className={button} disabled={!valid} onClick={() => onCheck(code.trim())}>Check code</button>
    </div>
  );
}

function Listing({ listing }: { listing: Review['listings'][number] }) {
  const slug = listing.slug;
  if (!slug && !listing.title) return <bdi>Saved listing</bdi>;
  const ref = slug && /^[a-z0-9][a-z0-9-]{0,199}$/i.test(slug) ? slug : LISTING_UUID.test(listing.id) ? listing.id : null;
  const title = plain(listing.title, 'Saved listing');
  return <bdi>{ref ? <a className="text-[#3F51B5] underline" href={'/listings/' + ref} target="_blank"
    rel="noopener noreferrer">{title}</a> : title}</bdi>;
}

function destinationName(summary: Review) {
  if (!summary.organization) return 'My account';
  const name = plain(summary.organization.name, '');
  return name ? `Organization “${name}”` : 'Organization';
}

const approvalDeadline = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'medium' });

function Summary({ summary, busy, needsApproval, onAttach }: {
  summary: Review; busy: boolean; needsApproval: boolean; onAttach: (assertion: string) => void;
}) {
  const end = needsApproval ? approvalDeadline.format(new Date(summary.expires)) : formatDate(summary.expires);
  return (
    <>
      <h1 className="text-2xl font-bold text-gray-900">Review a research workspace</h1>
      <aside className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-amber-950">
        <h2 className="font-semibold">Unverified AI agent content</h2>
        <p>This information may be wrong or try to mislead you. Check it carefully before attaching the workspace.</p>
      </aside>
      <section className={card}>
        <h2 className={heading}><bdi>{plain(summary.label, 'Research workspace')}</bdi></h2>
        <dl className="grid gap-3 sm:grid-cols-2">
          <div><dt className="text-gray-600">Created</dt><dd>{formatDate(summary.created)}</dd></div>
          <div><dt className="text-gray-600">Review ends</dt><dd>{end}</dd></div>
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
      <AttachForm destination={destinationName(summary)} needsApproval={needsApproval}
        end={end} busy={busy} onAttach={onAttach} />
    </>
  );
}

function AttachForm({ destination, needsApproval, end, busy, onAttach }: {
  destination: string; needsApproval: boolean; end: string; busy: boolean; onAttach: (assertion: string) => void;
}) {
  const [assertion, setAssertion] = useState('');
  const [accepted, setAccepted] = useState(false);
  const code = assertion.trim();
  const valid = !needsApproval || approvalCode.test(code);
  return (
    <section className={card}>
      <h2 className={heading}>Attach this workspace</h2>
      <p>Only unpaid research history will be imported. Payment details are not shown here.</p>
      <p>Destination <strong><bdi>{destination}</bdi></strong></p>
      {needsApproval && <>
        <label className="block font-medium">
          Approval code from your agent
          <CodeInput value={assertion} onChange={setAssertion} disabled={busy} required />
        </label>
        <p>Ask your agent for this code. It’s valid only until the review ends at {end}.</p>
        {assertion && !valid && <p role="alert">Attach is disabled because the approval code has the wrong format.
          Copy all 86 characters from your agent, including any hyphens or underscores.</p>}
      </>}
      <label className="flex items-start gap-3">
        <input type="checkbox" className="mt-1 size-5 shrink-0 accent-[#3F51B5]" checked={accepted}
          disabled={busy} onChange={event => setAccepted(event.target.checked)} />
        <span>I agree to attach this workspace to <strong><bdi>{destination}</bdi></strong>. I understand this content
          comes from an unverified AI agent and may be wrong or try to mislead you.</span>
      </label>
      <button className={button} disabled={!accepted || !valid || busy} onClick={() => onAttach(code)}>
        {busy ? 'Attaching…' : 'Attach workspace'}
      </button>
    </section>
  );
}

function Attached({ receipt, busy, onUndo }: { receipt: Receipt; busy: boolean; onUndo: () => void }) {
  return (
    <section className={card}>
      <h1 className={heading} tabIndex={-1} ref={focusHeading}>Workspace attached</h1>
      <p>Attached to <strong><bdi>{receipt.destination}</bdi></strong>.</p>
      <p>The agent’s earlier access has ended. It needs your permission to access the workspace again.</p>
      <p className="text-amber-900">Content from an unverified AI agent may be wrong or try to mislead you.</p>
      <p>Find this workspace in <WorkspaceLink /> after signing in again.</p>
      <UndoAttachment until={receipt.until} busy={busy} onUndo={onUndo} />
    </section>
  );
}
