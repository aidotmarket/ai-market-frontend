'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useAuthStore } from '@/store/auth';
import { subscribeAuthSessionOwner } from '@/lib/auth-session-owner';
import { sellerQuestionsEnabled } from '@/lib/agent-pages';
import {
  AgentSession, SignInAgain, button, card, field, formatDate, heading, inertText, plain, secondary, useSubmit,
} from '@/components/agents/AgentSession';
import {
  blockAgent, closeThread, getPreference, getThread, getThreads, replyToThread, reportThread, setPreference,
  type Question, type ReportReason, type Thread,
} from '@/api/seller-questions';
import { agentSessionId, type SellerFailure } from '@/api/provisional-request';

const path = '/dashboard/seller/inquiries';
const failureText: Record<SellerFailure, string> = {
  unavailable: 'This question or setting is no longer available.',
  'sign-in': 'Please sign in again with your seller account.',
  unauthorized: 'Try again or sign in again with your seller account.',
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
  report: 'We couldn’t report this question. Please try again.',
};
const reasons: Record<ReportReason, string> = {
  spam: 'Spam', misleading: 'Misleading', abusive: 'Abusive', other: 'Something else',
};
const senders = { agent: 'AI agent', seller: 'You', system_facts: 'ai.market', unknown: 'Unknown sender' };
const states = { pending: 'Awaiting your reply', answered: 'Replied', closed: 'Closed', blocked: 'Blocked' };
const sectionClass = card + ' min-w-0 text-sm leading-6 text-gray-700 [overflow-wrap:anywhere]';
const warning = 'Untrusted agent content. Check it before acting.';
const focus = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3F51B5]';

type Attempt = { key: string; previous: Set<string> };
type Reply = { userId: string; threadId: string; body: string; attempt?: Attempt };
type Memory = RefObject<{ reply?: Reply; writing?: boolean }>;

export default function AgentQuestions() {
  const seller = useAuthStore(s => s.user?.role === 'seller' && s.user.status === 'active' &&
    s.hydrated && !s.isLoading && s.isAuthenticated && s.token ? s.user.id : null);
  const verified = useAuthStore(s => !!s.user?.email_verified_at);
  // Only the seller's reply and write status can outlive a visit. Observe every
  // credential change, including intermediate states batched by React.
  const memory = useRef<Memory['current']>({});
  useLayoutEffect(() => {
    if (!seller || !verified) return;
    const clear = () => { memory.current = {}; };
    const stopOwner = subscribeAuthSessionOwner(clear);
    const stopAuth = useAuthStore.subscribe(({ user, token, isAuthenticated }) => {
      if (!isAuthenticated || user?.id !== seller || !token || !agentSessionId(token, seller)) clear();
    });
    window.addEventListener('pagehide', clear);
    return () => {
      stopOwner();
      stopAuth();
      window.removeEventListener('pagehide', clear);
      clear();
    };
  }, [seller, verified]);
  if (!sellerQuestionsEnabled() || !seller) return null;
  if (!verified) return <section className={sectionClass}>
    <p>Questions from AI agents require a verified email address.</p>
  </section>;
  return (
    <AgentSession path={path}>
      {signal => <Questions signal={signal} userId={seller} memory={memory} />}
    </AgentSession>
  );
}

function useRead<T>(signal: AbortSignal, read: (signal: AbortSignal) => Promise<T>) {
  const token = useAuthStore(s => s.token);
  const [value, setValue] = useState<T>();
  const [failure, setFailure] = useState<SellerFailure>();
  const [refusedToken, setRefusedToken] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let current = true;
    queueMicrotask(() => {
      if (!current || signal.aborted) return;
      const credential = useAuthStore.getState().token;
      read(signal).then(result => {
        if (current && !signal.aborted) setValue(result);
      }).catch(error => {
        if (!current || signal.aborted) return;
        if (error === 'unauthorized') requireRetry(credential);
        else setFailure(error);
      }).finally(() => {
        if (current && !signal.aborted) setLoading(false);
      });
    });
    return () => { current = false; };
  }, [read, signal, version]);

  function requireRetry(credential: string | null) {
    setRefusedToken(credential);
    setFailure('unauthorized');
  }

  const reload = useCallback(() => {
    setLoading(true);
    setFailure(undefined);
    setRefusedToken(null);
    setVersion(previous => previous + 1);
  }, []);

  useEffect(() => {
    if (refusedToken && token !== refusedToken && !signal.aborted) reload();
  }, [refusedToken, token, signal, reload]);

  return { value, setValue, loading, failure, reload, requireRetry };
}

function SignInPrompt({ retry }: { retry?: () => void }) {
  return (
    <div className="flex flex-wrap items-end gap-3">
      <SignInAgain path={path}>{failureText[retry ? 'unauthorized' : 'sign-in']}</SignInAgain>
      {retry && <button className={secondary} onClick={retry}>Try again</button>}
    </div>
  );
}

function ReadError({ failure, retry }: { failure: SellerFailure; retry: () => void }) {
  return (
    <div className="space-y-2">
      <p role="alert">{failureText[failure]}</p>
      <button className={secondary} onClick={retry}>Try again</button>
    </div>
  );
}

function Confirm({ label, children, onConfirm, disabled, choice, confirmLabel }: {
  label: string; children: ReactNode; onConfirm: (reason?: ReportReason) => void; disabled: boolean;
  choice?: string; confirmLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<ReportReason>();
  const trigger = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const firstReason = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (open) (choice ? firstReason : cancel).current?.focus();
  }, [open, choice]);

  function dismiss() {
    setOpen(false);
    setReason(undefined);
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
        {choice && <fieldset className="space-y-1">
          <legend className="font-semibold">{choice}</legend>
          {Object.entries(reasons).map(([value, name], index) => (
            <label key={value} className="flex min-h-11 items-center gap-2">
              <input ref={index === 0 ? firstReason : undefined} type="radio" name="report-reason" value={value} className={focus}
                onChange={() => setReason(value as ReportReason)} />
              {name}
            </label>
          ))}
        </fieldset>}
        <div className="flex flex-wrap gap-2">
          <button ref={cancel} className={secondary + ' ' + focus} onClick={dismiss}>Cancel</button>
          <button className={button + ' ' + focus} disabled={disabled || (!!choice && !reason)}
            onClick={() => { dismiss(); onConfirm(reason); }}>
            {confirmLabel ?? 'Confirm ' + label.toLowerCase()}
          </button>
        </div>
      </div>}
    </div>
  );
}

function Questions({ signal, userId, memory }: { signal: AbortSignal; userId: string; memory: Memory }) {
  const preference = useRead(signal, getPreference);
  const [pages, setPages] = useState<(string | null)[]>([null]);
  const cursor = pages[pages.length - 1];
  const readInbox = useCallback((signal: AbortSignal) => getThreads(cursor, signal), [cursor]);
  const inbox = useRead(signal, readInbox);
  const [selection, setSelection] = useState<{ row: Question; restored?: Reply }>();
  const selected = selection?.row;
  const [blocked, setBlocked] = useState<Set<string>>(() => new Set());
  const [notice, setNotice] = useState('');
  const [error, setError] = useState<SellerFailure>();
  const { busy, submit: run } = useSubmit(signal);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const result = useRef<HTMLParagraphElement>(null);

  useLayoutEffect(() => {
    if (memory.current.writing) {
      setError('unknown');
      memory.current.writing = false;
    }
  }, [memory]);

  useLayoutEffect(() => {
    const reply = memory.current.reply;
    if (!reply || selected || inbox.loading || inbox.failure || !inbox.value || signal.aborted) return;
    const row = inbox.value.threads.find(item => item.id === reply.threadId);
    if (row && reply.userId === userId) {
      setSelection({ row, restored: reply });
    } else {
      memory.current.reply = undefined;
      if (reply.userId === userId) setNotice('Your reply text is no longer shown here. Open the question to see whether a reply was sent.');
    }
  }, [memory, userId, selected, inbox.loading, inbox.failure, inbox.value, signal]);

  function submit(action: () => Promise<void>) {
    return run(async () => {
      memory.current.writing = true;
      try {
        await action();
      } finally {
        if (!signal.aborted) memory.current.writing = false;
      }
    });
  }

  function page(next: (string | null)[]) {
    setPages(next);
    memory.current.reply = undefined;
    setSelection(undefined);
    setNotice('');
    setError(undefined);
    inbox.reload();
    listHeading.current?.focus();
  }

  async function changePreference(optIn: boolean) {
    const credential = useAuthStore.getState().token;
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
      if (failure === 'unauthorized') {
        preference.requireRetry(credential);
        return;
      }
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
  const unauthorized = preference.failure === 'unauthorized' || inbox.failure === 'unauthorized';
  const signIn = unauthorized || error === 'sign-in' || preference.failure === 'sign-in' || inbox.failure === 'sign-in';
  function retryReads() {
    if (preference.failure === 'unauthorized') preference.reload();
    if (inbox.failure === 'unauthorized') inbox.reload();
  }
  const disabled = busy || inbox.loading;
  const currentRow = inbox.value?.threads.find(row => row.id === selected?.id);
  return (
    <section aria-labelledby="agent-questions" className={sectionClass}>
      <h2 className={heading + ' scroll-mt-24'} id="agent-questions" ref={listHeading} tabIndex={-1}>Questions from AI agents</h2>
      {signIn || unavailable ? <>
        {error === 'unknown' && <p role="alert">{failureText[error]}</p>}
        {signIn ? <SignInPrompt retry={unauthorized ? retryReads : undefined} />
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
        <p role={error ? 'alert' : 'status'} tabIndex={-1} className="scroll-mt-24 empty:sr-only" ref={result}>
          {error && failureText[error]}{error && notice && ' '}{notice}
        </p>
        {inbox.loading && <p role="status">Loading questions…</p>}
        {inbox.failure ? <ReadError failure={inbox.failure} retry={inbox.reload} />
          : inbox.loading && !selected ? null
          : !inbox.value?.threads.length ? <p>No questions from AI agents yet.</p>
          : <ul className="space-y-3">
            {inbox.value.threads.map((row, index) => (
              <li key={row.id} className="rounded-lg border border-gray-200 p-3">
                <button className={'block w-full text-left ' + focus} disabled={disabled} aria-expanded={selected?.id === row.id}
                  aria-label={`${selected?.id === row.id ? 'Hide' : 'View'} question ${index + 1} ${listingTitle(row)} ${states[row.state]}`}
                  onClick={() => {
                    memory.current.reply = undefined;
                    setSelection(selected?.id === row.id ? undefined : { row });
                    setNotice('');
                    setError(undefined);
                  }}>
                  <Summary row={row} blocked={blocked.has(row.principal)} />
                  <span className="font-semibold text-[#3F51B5]">{selected?.id === row.id ? 'Hide question' : 'View question'}</span>
                </button>
                <span className="block font-medium text-amber-900">{warning}</span>
                {row.latest && <Message message={row.latest} />}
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
      {selection && <History key={selection.row.id} row={selection.row} restored={selection.restored}
        userId={userId} memory={memory} latest={currentRow} blocked={blocked.has(selection.row.principal)}
        signal={signal} disabled={disabled} unavailable={signIn || unavailable} retryable={unauthorized}
        submit={submit} complete={complete} refresh={inbox.reload} />}
    </section>
  );
}

function listingTitle(row: Question) {
  return plain(row.title, plain(row.slug, 'Listing question'));
}

function Summary({ row, blocked }: { row: Question; blocked: boolean }) {
  return (
    <>
      <span className="block font-semibold text-gray-900"><bdi>{listingTitle(row)}</bdi></span>
      <span className="flex flex-wrap gap-x-3">
        <span className="rounded-full bg-indigo-50 px-2 font-medium text-indigo-900">{row.verifiedPayer ? 'Agent with verified payer' : 'Unverified agent'}</span>
        <span>{states[row.state]}</span>
        {blocked && <span className="font-semibold">Agent blocked</span>}
        <span>{formatDate(row.updated)}</span>
      </span>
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

function History({ row, restored, userId, memory, latest, blocked, signal, disabled, unavailable, retryable, submit, complete, refresh }: {
  restored?: Reply; userId: string; memory: Memory;
  row: Question; latest?: Question; blocked: boolean; signal: AbortSignal; disabled: boolean; unavailable: boolean;
  retryable: boolean;
  submit: ReturnType<typeof useSubmit>['submit']; complete: (message: string, blockedPrincipal?: string) => void; refresh: () => void;
}) {
  const read = useCallback((signal: AbortSignal) => getThread(row, signal), [row]);
  const thread = useRead(signal, read);
  const [draft, setDraft] = useState(restored?.body ?? '');
  const attempt = useRef(restored?.attempt);
  const [delivered, setDelivered] = useState(false);
  const [reference, setReference] = useState<string>();
  const [failure, setFailure] = useState<{ code: SellerFailure; action: keyof typeof refusal }>();
  const [tooLong, setTooLong] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const length = [...draft].length;
  const state = thread.value?.state;
  const stale = latest && thread.value && Date.parse(latest.updated) > Date.parse(thread.value.updated);
  const unauthorized = thread.failure === 'unauthorized';
  const signIn = unauthorized || failure?.code === 'sign-in' || thread.failure === 'sign-in';
  const canReply = !unavailable && !signIn && !thread.loading && !thread.failure && !stale && state === 'pending' && !blocked;
  useLayoutEffect(() => { title.current?.focus(); }, []);

  function markDelivered() {
    memory.current.reply = undefined;
    attempt.current = undefined;
    setFailure(undefined);
    setDelivered(true);
  }

  useLayoutEffect(() => {
    const sent = attempt.current;
    // The relay stores the exact body. An identical reply from an earlier turn
    // cannot establish delivery of this attempt.
    if (sent && thread.value?.messages.some(message =>
      message.author === 'seller' && message.body === draft && !sent.previous.has(message.id))) {
      markDelivered();
    }
  }, [thread.value, draft]);

  async function act(action: keyof typeof refusal, reason?: ReportReason) {
    if (!thread.value) return;
    const credential = useAuthStore.getState().token;
    setFailure(undefined);
    try {
      if (action === 'reply') {
        const previous = new Set(thread.value.messages.map(message => message.id));
        attempt.current ??= { key: crypto.randomUUID(), previous };
        memory.current.reply = { userId, threadId: row.id, body: draft, attempt: attempt.current };
        const receipt = await replyToThread(row, draft, attempt.current.key, signal);
        if (signal.aborted) return;
        if (receipt.state !== 'answered') {
          markDelivered();
          refresh();
          thread.reload();
          return;
        }
      } else if (action === 'report') {
        if (!reason) return;
        const result = await reportThread(row, reason, signal);
        if (signal.aborted) return;
        setReference(result);
        title.current?.focus();
        return;
      } else if (action === 'close') {
        await closeThread(row, signal);
      } else {
        await blockAgent(row, signal);
      }
      if (!signal.aborted) complete({ reply: 'Reply sent.', close: 'Question closed.', block: 'Agent blocked.' }[action],
        action === 'block' ? row.principal : undefined);
    } catch (error) {
      if (signal.aborted) return;
      if (error === 'unauthorized') {
        thread.requireRetry(credential);
        return;
      }
      setFailure({ code: error as SellerFailure, action });
      title.current?.focus();
      refresh();
      thread.reload();
    }
  }

  const canSend = canReply && !disabled && !delivered && !!draft.trim() && length <= 500;
  const replyForm = (
    <form className="space-y-2" onSubmit={event => {
      event.preventDefault();
      if (canSend) void submit(() => act('reply'));
    }}>
      <label htmlFor="agent-reply" className="font-semibold text-gray-900">Reply to the agent</label>
      <p id="reply-rules">Web addresses and contact details are not allowed.</p>
      <textarea id="agent-reply" className={field + ' ' + focus} rows={3} value={draft}
        aria-describedby="reply-rules reply-count" readOnly={disabled}
        onChange={event => {
          const exceedsLimit = [...event.target.value].length > 500;
          setTooLong(exceedsLimit);
          if (exceedsLimit) return;
          memory.current.reply = event.target.value ? { userId, threadId: row.id, body: event.target.value } : undefined;
          setDraft(event.target.value);
          attempt.current = undefined;
          setDelivered(false);
          setFailure(undefined);
        }} />
      <p id="reply-count" aria-live="polite">{length} of 500 characters</p>
      {tooLong && <p role="alert">That text was too long. Your reply still has a limit of 500 characters.</p>}
      {canReply && <button type="submit" className={button + ' ' + focus} disabled={!canSend}>Send reply</button>}
    </form>
  );

  return (
    <div className="mt-4 space-y-3 border-t border-gray-200 pt-4">
      <h3 className="scroll-mt-24 font-semibold text-gray-900" ref={title} tabIndex={-1}>Question history</h3>
      {restored && !delivered && draft && <p role="status" className="text-gray-600">We kept your unsent reply.</p>}
      {delivered && <p role="status">Your earlier reply was delivered. {canReply && 'Edit your draft to answer the new question.'}</p>}
      {failure && failure.code !== 'sign-in' && <p role="alert">
        {failure.code === 'invalid' ? refusal[failure.action] : failureText[failure.code]}
      </p>}
      {unavailable ? null
        : signIn ? <SignInPrompt retry={unauthorized ? thread.reload : undefined} />
        : thread.loading ? <p role="status">Loading this question…</p>
        : thread.failure ? <ReadError failure={thread.failure} retry={thread.reload} />
        : stale ? <ReadError failure="conflict" retry={thread.reload} />
        : thread.value && <>
          <Summary row={{ ...row, ...thread.value }} blocked={blocked} />
          <span className="block font-medium text-amber-900">{warning}</span>
          <ol className="divide-y divide-gray-200">
            {thread.value.messages.map(message => <li key={message.id} className="py-2">
              <Message message={message} />
              <time dateTime={message.created}>{formatDate(message.created)}</time>
            </li>)}
          </ol>
          {canReply && replyForm}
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
            {reference || thread.value.reported
              ? <p role="status">{reference ? 'Reported to ai.market. Reference ' + reference : 'You reported this question.'}</p>
              : <Confirm label="Report question" disabled={disabled} confirmLabel="Send report"
                choice="Why are you reporting this question?" onConfirm={reason => void submit(() => act('report', reason))}>
                We send the kind of question and your reason to ai.market support. The agent isn’t told.
                Reporting doesn’t close the question or block the agent.
              </Confirm>}
          </div>
        </>}
      {draft && !canReply && (unauthorized || retryable ? replyForm : <div>
        <p className="font-medium">Your draft</p>
        <bdi>{inertText(draft)}</bdi>
      </div>)}
    </div>
  );
}
