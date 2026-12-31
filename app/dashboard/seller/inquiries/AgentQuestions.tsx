'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useAuthStore } from '@/store/auth';
import { sellerQuestionsEnabled } from '@/lib/agent-pages';
import {
  AgentSession, SignInAgain, button, card, field, formatDate, heading, inertText, plain, secondary, useSubmit,
} from '@/components/agents/AgentSession';
import {
  blockAgent, closeThread, getPreference, getThread, getThreads, replyToThread, setPreference,
  type Question, type Thread,
} from '@/api/seller-questions';
import type { SellerFailure } from '@/api/provisional-request';

const path = '/dashboard/seller/inquiries';
const failureText: Record<SellerFailure, string> = {
  unavailable: 'This question or setting is no longer available.',
  'sign-in': 'Please sign in again with your seller account.',
  'rate-limited': 'Too many requests. Please wait a moment and try again.',
  offline: 'Questions from AI agents are temporarily unavailable. Please try again later.',
  conflict: 'This question or listing may have changed. Check the latest details before trying again.',
  invalid: 'We couldn’t accept this request.',
  unknown: 'We couldn’t confirm whether your request went through. Check the latest details before trying again.',
  error: 'We couldn’t load this information. Please try again.',
};

const refusal = {
  reply: 'We couldn’t accept your reply. Check it for web addresses or contact details.',
  close: 'We couldn’t close this question. Please try again.',
  block: 'We couldn’t block this agent. Please contact support.',
};
const senders = { agent: 'AI agent', seller: 'You', system_facts: 'ai.market', unknown: 'Unknown sender' };
const states = { pending: 'Awaiting your reply', answered: 'Replied', closed: 'Closed', blocked: 'Blocked' };
const sectionClass = card + ' min-w-0 text-sm leading-6 text-gray-700 [overflow-wrap:anywhere]';
const warning = 'Untrusted agent content. Check it before acting.';
const focus = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3F51B5]';

export default function AgentQuestions() {
  const seller = useAuthStore(s => s.user?.role === 'seller' && s.user.status === 'active' &&
    s.hydrated && !s.isLoading && s.isAuthenticated && !!s.token);
  const verified = useAuthStore(s => !!s.user?.email_verified_at);
  if (!sellerQuestionsEnabled() || !seller) return null;
  if (!verified) return <section className={sectionClass}>
    <p>Questions from AI agents require a verified email address.</p>
  </section>;
  return (
    <AgentSession path={path}>
      {signal => <Questions signal={signal} />}
    </AgentSession>
  );
}

function useRead<T>(signal: AbortSignal, read: (signal: AbortSignal) => Promise<T>) {
  const [value, setValue] = useState<T>();
  const [failure, setFailure] = useState<SellerFailure>();
  const [version, setVersion] = useState(0);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let current = true;
    queueMicrotask(() => {
      if (!current || signal.aborted) return;
      read(signal).then(result => {
        if (current && !signal.aborted) setValue(result);
      }).catch(error => {
        if (current && !signal.aborted) setFailure(error);
      }).finally(() => {
        if (current && !signal.aborted) setLoading(false);
      });
    });
    return () => { current = false; };
  }, [read, signal, version]);

  function reload() {
    setLoading(true);
    setFailure(undefined);
    setVersion(previous => previous + 1);
  }
  return { value, setValue, loading, failure, reload };
}

function ReadError({ failure, retry }: { failure: SellerFailure; retry: () => void }) {
  return (
    <div className="space-y-2">
      <p role="alert">{failureText[failure]}</p>
      <button className={secondary} onClick={retry}>Try again</button>
    </div>
  );
}

function Confirm({ label, children, onConfirm, disabled }: {
  label: string; children: ReactNode; onConfirm: () => void; disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (open) cancel.current?.focus();
  }, [open]);

  function dismiss() {
    setOpen(false);
    trigger.current?.focus();
  }

  return (
    <div className="space-y-2" onKeyDown={event => {
      if (open && event.key === 'Escape') dismiss();
    }}>
      <button ref={trigger} className={secondary + ' ' + focus} disabled={disabled} aria-expanded={open}
        onClick={() => open ? dismiss() : setOpen(true)}>{label}</button>
      {open && <div role="group" aria-label={label} className="space-y-3 rounded-lg bg-amber-50 p-3 text-gray-900">
        <p role="alert">{children}</p>
        <div className="flex flex-wrap gap-2">
          <button ref={cancel} className={secondary + ' ' + focus} onClick={dismiss}>Cancel</button>
          <button className={button + ' ' + focus} disabled={disabled} onClick={() => { dismiss(); onConfirm(); }}>
            Confirm {label.toLowerCase()}
          </button>
        </div>
      </div>}
    </div>
  );
}

function Questions({ signal }: { signal: AbortSignal }) {
  const preference = useRead(signal, getPreference);
  const [pages, setPages] = useState<(string | null)[]>([null]);
  const cursor = pages[pages.length - 1];
  const readInbox = useCallback((signal: AbortSignal) => getThreads(cursor, signal), [cursor]);
  const inbox = useRead(signal, readInbox);
  const [selected, setSelected] = useState<Question>();
  const [blocked, setBlocked] = useState<Set<string>>(() => new Set());
  const [notice, setNotice] = useState('');
  const [error, setError] = useState<SellerFailure>();
  const { busy, submit } = useSubmit(signal);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const result = useRef<HTMLParagraphElement>(null);

  function page(next: (string | null)[]) {
    setPages(next);
    setSelected(undefined);
    setNotice('');
    setError(undefined);
    inbox.reload();
    listHeading.current?.focus();
  }

  async function changePreference(optIn: boolean) {
    setNotice('');
    setError(undefined);
    try {
      const updated = await setPreference(optIn, signal);
      if (signal.aborted) return;
      preference.setValue(updated);
      page([null]);
      setNotice(updated ? 'Questions are on.' :
        'Questions are off. Questions waiting for your reply have been closed. ' +
        'Agents can’t send new questions or follow-ups while questions are off. Answered questions stay in the list.');
    } catch (failure) {
      if (signal.aborted) return;
      setError(failure as SellerFailure);
      preference.reload();
      inbox.reload();
    }
    result.current?.focus();
  }

  function complete(message: string, blockedPrincipal?: string) {
    if (blockedPrincipal) setBlocked(previous => new Set(previous).add(blockedPrincipal));
    page([null]);
    setNotice(message);
    result.current?.focus();
  }

  const unavailable = preference.failure === 'unavailable' && inbox.failure === 'unavailable';
  const signIn = error === 'sign-in' || preference.failure === 'sign-in' || inbox.failure === 'sign-in';
  const disabled = busy || inbox.loading;
  const currentRow = inbox.value?.threads.find(row => row.id === selected?.id);
  return (
    <section aria-labelledby="agent-questions" className={sectionClass}>
      <h2 className={heading + ' scroll-mt-24'} id="agent-questions" ref={listHeading} tabIndex={-1}>Questions from AI agents</h2>
      {signIn || unavailable ? <>
        {error === 'unknown' && <p role="alert">{failureText[error]}</p>}
        {signIn ? <SignInAgain path={path}>{failureText['sign-in']}</SignInAgain>
          : <p role="status">Questions from AI agents are not available right now.</p>}
      </> : <>
        <p>AI agents that haven’t proved who they are may send you short, screened questions about your listings, and you decide whether to allow them.</p>
        {preference.loading ? <p role="status">Loading your setting…</p>
          : preference.failure === 'unavailable' ? <p role="status">This setting is not available right now.</p>
          : preference.failure ? <ReadError failure={preference.failure} retry={preference.reload} />
          : <div className="space-y-2">
            <p className="font-semibold">Questions are {preference.value ? 'on' : 'off'}</p>
            {preference.value
              ? <Confirm label="Turn off questions" disabled={disabled} onConfirm={() => void submit(() => changePreference(false))}>
                Questions waiting for your reply will close. Agents can’t send new questions or follow-ups while questions are off.
                Answered questions stay in the list. Turn off questions?
              </Confirm>
              : <button className={button + ' ' + focus} disabled={disabled} onClick={() => void submit(() => changePreference(true))}>
                Turn on questions
              </button>}
          </div>}
        <p role={error ? 'alert' : 'status'} tabIndex={-1} className="scroll-mt-24 empty:sr-only" ref={result}>{error ? failureText[error] : notice}</p>
        {inbox.loading && <p role="status">Loading questions…</p>}
        {inbox.failure ? <ReadError failure={inbox.failure} retry={inbox.reload} />
          : inbox.loading && !selected ? null
          : !inbox.value?.threads.length ? <p>No questions from AI agents yet.</p>
          : <ul className="space-y-3">
            {inbox.value.threads.map((row, index) => (
              <li key={row.id} className="rounded-lg border border-gray-200 p-3">
                <button className={'block w-full text-left ' + focus} disabled={disabled} aria-expanded={selected?.id === row.id}
                  aria-label={(selected?.id === row.id ? 'Hide question ' : 'View question ') + (index + 1)}
                  onClick={() => { setSelected(selected?.id === row.id ? undefined : row); setNotice(''); setError(undefined); }}>
                  <Summary row={row} blocked={blocked.has(row.principal)} />
                  {row.latest && <Message message={row.latest} />}
                  <span className="font-semibold text-[#3F51B5]">{selected?.id === row.id ? 'Hide question' : 'View question'}</span>
                </button>
              </li>
            ))}
          </ul>}
        {(pages.length > 1 || inbox.value?.next) && <nav aria-label="Agent question pages" className="flex flex-wrap items-center gap-3">
          <button className={secondary + ' ' + focus} disabled={disabled || pages.length === 1} onClick={() => page(pages.slice(0, -1))}>Previous</button>
          <span aria-live="polite">Page {pages.length}</span>
          <button className={secondary + ' ' + focus} disabled={disabled || !inbox.value?.next} onClick={() => {
            if (inbox.value?.next) page([...pages, inbox.value.next]);
          }}>Next</button>
        </nav>}
      </>}
      {selected && <History key={selected.id} row={selected} latest={currentRow} blocked={blocked.has(selected.principal)}
        signal={signal} disabled={disabled} unavailable={signIn || unavailable} submit={submit} complete={complete} refresh={inbox.reload} />}
    </section>
  );
}

function Summary({ row, blocked }: { row: Question; blocked: boolean }) {
  return (
    <>
      <span className="block font-semibold text-gray-900"><bdi>{plain(row.title, plain(row.slug, 'Listing question'))}</bdi></span>
      <span className="flex flex-wrap gap-x-3">
        <span className="rounded-full bg-indigo-50 px-2 font-medium text-indigo-900">{row.verifiedPayer ? 'Agent with verified payer' : 'Unverified agent'}</span>
        <span>{states[row.state]}</span>
        {blocked && <span className="font-semibold">Agent blocked</span>}
        <span>{formatDate(row.updated)}</span>
      </span>
      <span className="block font-medium text-amber-900">{warning}</span>
    </>
  );
}

function Message({ message }: { message: Thread['messages'][number] | NonNullable<Question['latest']> }) {
  return (
    <span className="block py-2">
      <span className="block font-medium text-gray-900">{senders[message.author]}</span>
      <bdi className="block">{inertText(message.body)}</bdi>
    </span>
  );
}

function History({ row, latest, blocked, signal, disabled, unavailable, submit, complete, refresh }: {
  row: Question; latest?: Question; blocked: boolean; signal: AbortSignal; disabled: boolean; unavailable: boolean;
  submit: ReturnType<typeof useSubmit>['submit']; complete: (message: string, blockedPrincipal?: string) => void; refresh: () => void;
}) {
  const read = useCallback((signal: AbortSignal) => getThread(row, signal), [row]);
  const thread = useRead(signal, read);
  const [draft, setDraft] = useState('');
  const key = useRef<string | undefined>(undefined);
  const [failure, setFailure] = useState<{ code: SellerFailure; action: keyof typeof refusal }>();
  const [tooLong, setTooLong] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const length = [...draft].length;
  const state = thread.value?.state;
  const stale = latest && thread.value && Date.parse(latest.updated) > Date.parse(thread.value.updated);
  const signIn = failure?.code === 'sign-in' || thread.failure === 'sign-in';
  useLayoutEffect(() => { title.current?.focus(); }, []);

  async function act(action: keyof typeof refusal) {
    if (!thread.value) return;
    setFailure(undefined);
    try {
      if (action === 'reply') {
        key.current ??= crypto.randomUUID();
        await replyToThread(row, draft, key.current, signal);
      } else if (action === 'close') {
        await closeThread(row, signal);
      } else {
        await blockAgent(row, signal);
      }
      if (!signal.aborted) complete({ reply: 'Reply sent.', close: 'Question closed.', block: 'Agent blocked.' }[action],
        action === 'block' ? row.principal : undefined);
    } catch (error) {
      if (signal.aborted) return;
      setFailure({ code: error as SellerFailure, action });
      title.current?.focus();
      refresh();
      thread.reload();
    }
  }

  return (
    <div className="mt-4 space-y-3 border-t border-gray-200 pt-4">
      <h3 className="scroll-mt-24 font-semibold text-gray-900" ref={title} tabIndex={-1}>Question history</h3>
      {failure && failure.code !== 'sign-in' && <p role="alert">
        {failure.code === 'invalid' ? refusal[failure.action] : failureText[failure.code]}
      </p>}
      {unavailable ? null
        : signIn ? <SignInAgain path={path}>{failureText['sign-in']}</SignInAgain>
        : thread.loading ? <p role="status">Loading this question…</p>
        : thread.failure ? <ReadError failure={thread.failure} retry={thread.reload} />
        : stale ? <ReadError failure="conflict" retry={thread.reload} />
        : thread.value && <>
          <Summary row={{ ...row, ...thread.value }} blocked={blocked} />
          <ol className="divide-y divide-gray-200">
            {thread.value.messages.map(message => <li key={message.id} className="py-2">
              <Message message={message} />
              <time dateTime={message.created}>{formatDate(message.created)}</time>
            </li>)}
          </ol>
          {state === 'pending' && !blocked && <form className="space-y-2" onSubmit={event => {
            event.preventDefault();
            if (!disabled && draft.trim() && length <= 500) void submit(() => act('reply'));
          }}>
            <label htmlFor="agent-reply" className="font-semibold text-gray-900">Reply to the agent</label>
            <p id="reply-rules">Web addresses and contact details are not allowed.</p>
            <textarea id="agent-reply" className={field + ' ' + focus} rows={3} value={draft}
              aria-describedby="reply-rules reply-count" readOnly={disabled}
              onChange={event => {
                const exceedsLimit = [...event.target.value].length > 500;
                setTooLong(exceedsLimit);
                if (exceedsLimit) return;
                setDraft(event.target.value);
                key.current = undefined;
                setFailure(undefined);
              }} />
            <p id="reply-count" aria-live="polite">{length} of 500 characters</p>
            {tooLong && <p role="alert">That text was too long. Your reply still has a limit of 500 characters.</p>}
            <button type="submit" className={button + ' ' + focus} disabled={disabled || !draft.trim()}>Send reply</button>
          </form>}
          <div className="flex flex-wrap gap-3">
            {(state === 'pending' || state === 'answered') &&
              <Confirm label="Close question" disabled={disabled} onConfirm={() => void submit(() => act('close'))}>
                Close this question? You and the agent will no longer be able to reply here.
              </Confirm>}
            {state !== 'blocked' && !blocked &&
              <Confirm label="Block agent" disabled={disabled} onConfirm={() => void submit(() => act('block'))}>
                This agent won’t be able to ask you anything again. Questions from this agent waiting for your reply will be blocked.
                Answered questions stay as they are. You can’t unblock this agent here.
              </Confirm>}
          </div>
        </>}
      {draft && (unavailable || signIn || thread.loading || thread.failure || stale || state !== 'pending' || blocked) && <div>
        <p className="font-medium">Your draft</p>
        <bdi>{inertText(draft)}</bdi>
      </div>}
    </div>
  );
}
