'use client';

import Link from 'next/link';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useAuthStore } from '@/store/auth';
import { authSessionOwner, isAuthSessionOwner, subscribeAuthSessionOwner } from '@/lib/auth-session-owner';
import { parseRequestCommandResult, getRequestThreadSelector, getRequestThreadMessages, sendRequestThreadMessage, reconcileRequestThreadMessage } from '@/api/data-requests';
import { parseRequestThreadSelector, parseRequestThreadHistory } from '@/api/data-requests';
import { useViewRecovery, RecoveryDisplayBoundary, RecoveryRenderBoundary } from './SessionViewRecovery';
import type { RequestThreadSelector, RequestThreadHistory, RequestMessageCommand, RequestCommandResult } from '@/api/data-requests';

export const PRIVATE_CONVERSATION_HEADING_ID = 'private-conversation-heading';

const button = 'rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium focus:ring-2 focus:ring-[#3F51B5] disabled:opacity-50';
const resultText = {
  local_not_sent: 'Message not sent. The conversation is not ready. Retry this same message when it is current.',
  sent: 'Message sent. The conversation shows the approved text.',
  processing: 'Your message is still being checked. Delivery is not confirmed.',
  processing_failed: 'The message check is unavailable. Your message was not sent. You can retry this same message.',
  held: 'Message not sent — it was held by automated safety review. Your draft is preserved below so you can remove personal/contact details or external links and try again.',
  clarification_requested: 'Message not sent — please clarify or revise your draft below before sending again.',
  refused: 'Message not sent — please revise your draft below (remove contact info or off-platform details) and try again.',
  unusable: 'Message not sent — a safe version could not be prepared. Your draft is preserved below so you can revise and resend.',
  unknown: 'We could not confirm whether your message was sent. Check the result before writing another message.',
};
// Thrown only by our admission callback; transport has not dispatched.
class LocalAdmissionRefused extends Error {}
type Attempt = { command: RequestMessageCommand; digest?: string; state: RequestCommandResult['state'] | 'local_not_sent'; busy: boolean; flight?: symbol };
type SelectionSettled = (responseId: string, heading: HTMLHeadingElement | null) => void;
export type ResponseThreadSummary = { price?: number | string | null; timeline?: string | null; status?: string };

function formatResponseOptionLabel(index: number, responseId: string, summary?: ResponseThreadSummary): string {
  if (!summary) return `Response ${index + 1} · ${responseId}`;
  const parts: string[] = [`Response ${index + 1}`];
  const numericPrice = summary.price != null && summary.price !== '' ? Number(summary.price) : NaN;
  if (Number.isFinite(numericPrice)) parts.push(`$${numericPrice.toLocaleString()}`);
  if (summary.timeline) parts.push(summary.timeline);
  if (summary.status) parts.push(summary.status.replace(/_/g, ' '));
  return parts.length > 1 ? parts.join(' · ') : `Response ${index + 1}`;
}

export default function RequestConversation({ requestId, requestStatus, buyerReplyCount, quoteRevision = 0, navigationRevision = 0, onSelectionSettled, responseSummaries }: { requestId: string; requestStatus: string; buyerReplyCount?: number; quoteRevision?: number; navigationRevision?: number; onSelectionSettled?: SelectionSettled; responseSummaries?: Record<string, ResponseThreadSummary> }) {
  const { user, token, isAuthenticated } = useAuthStore();
  const owner = useSyncExternalStore(subscribeAuthSessionOwner, authSessionOwner, authSessionOwner);
  if (!user || !token || !isAuthenticated) return null;
  return <OwnedConversation key={`${requestId}:${user.id}:${owner}`} requestId={requestId} requestStatus={requestStatus} buyerReplyCount={buyerReplyCount} quoteRevision={quoteRevision} navigationRevision={navigationRevision} principal={user.id} owner={owner} onSelectionSettled={onSelectionSettled} responseSummaries={responseSummaries} />;
}

function OwnedConversation({ requestId, requestStatus, buyerReplyCount, quoteRevision, navigationRevision, principal, owner, onSelectionSettled, responseSummaries }: { requestId: string; requestStatus: string; buyerReplyCount?: number; quoteRevision: number; navigationRevision: number; principal: string; owner: number; onSelectionSettled?: SelectionSettled; responseSummaries?: Record<string, ResponseThreadSummary> }) {
  const [selector, setSelector] = useState<RequestThreadSelector | null>(null);
  const [selection, setSelection] = useState('');
  const [selectorError, setSelectorError] = useState(false);
  const [selectorAbsent, setSelectorAbsent] = useState(false);
  const [selecting, setSelecting] = useState(true);
  const [locationRevision, setLocationRevision] = useState(0);
  const [reload, setReload] = useState(0);
  const [history, setHistory] = useState<RequestThreadHistory | null>(null);
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState(false);
  const [renderFailed, setRenderFailed] = useState(false);
  const [draft, setDraft] = useState('');
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [notice, setNotice] = useState('');
  // Only unresolved commands are retained across thread switches, in this owner’s memory.
  const pending = useRef(new Map<string, Attempt>());
  const active = useRef(false);
  const epoch = useRef(0);
  const recoveryGeneration = useRef(0);
  const current = useRef(selection);
  const currentStatus = useRef(requestStatus);
  currentStatus.current = requestStatus;
  const authority = useRef({ selector, history, readError, reading, selecting });
  authority.current = { selector, history, readError, reading, selecting };
  useEffect(() => {
    const changed = () => setLocationRevision(x => x + 1);
    window.addEventListener('popstate', changed);
    return () => window.removeEventListener('popstate', changed);
  }, []);
  function refresh() {
    recoveryGeneration.current++;
    authority.current = { ...authority.current, history: null, selecting: true };
    setHistory(null); setSelecting(true); setReload(x => x + 1);
  }
  const resultFocus = useRef<HTMLParagraphElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (!selecting) onSelectionSettled?.(selection, headingRef.current);
  }, [selecting, selection, onSelectionSettled]);
  useLayoutEffect(() => {
    if (attempt || notice) resultFocus.current?.focus();
  }, [attempt?.state, attempt?.busy, notice]);
  const alive = () => active.current && isAuthSessionOwner(owner) && useAuthStore.getState().user?.id === principal && !!useAuthStore.getState().token && useAuthStore.getState().isAuthenticated;
  const editGeneration = useRef(0);
  const recovery = useViewRecovery((readError || renderFailed) && !reading && !!selection, {
    selectionGeneration: () => epoch.current, view: 'request_thread', target: requestId + ':' + selection, reportTarget: selection ? { view: 'request_thread', request_id: requestId, response_id: selection } : undefined, failure: renderFailed ? 'render_failed' : 'normal_read_failed', current: alive,
    snapshot: () => ({ saved_drafts: [...pending.current.entries()], unsent_text: draft,
      conversation_selection: { requestId, selection, quoteRevision, navigationRevision, locationRevision },
      unknown_mutations: { attempt, pending: [...pending.current.entries()] }, generation: `${epoch.current}:${editGeneration.current}:${recoveryGeneration.current}` }),
    install: raw => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid thread read');
      const data = raw as { selection: unknown; history: unknown };
      const parsedSelector = parseRequestThreadSelector(data.selection, requestId, selection);
      const parsedHistory = parseRequestThreadHistory(data.history, requestId, selection);
      if (!parsedSelector.threads.some(t => t.response_id === selection)) throw new Error('Selection changed');
      const merged = { ...parsedHistory, items: [...parsedHistory.items,
        ...(history?.items.filter(m => !parsedHistory.items.some(n => n.id === m.id)) ?? [])] };
      // Keep the current selector object so its normal read effect cannot cause
      // a second history GET. Validate the returned exact selection above.
      setHistory(merged); setReadError(false); setRenderFailed(false); return merged;
    },
  });
  useLayoutEffect(() => { active.current = true; return () => { active.current = false; epoch.current++; }; }, []);
  useLayoutEffect(() => {
    current.current = selection;
    epoch.current++;
    setHistory(null); setReadError(false); setNotice('');
    const saved = pending.current.get(selection);
    if (saved && !saved.busy && saved.state === 'processing') saved.state = 'unknown';
    setAttempt(saved ? { ...saved } : null); setDraft(saved?.command.content ?? '');
  }, [selection]);
  useLayoutEffect(() => {
    let live = true;
    setSelecting(true); setSelectorError(false);
    const links = new URLSearchParams(window.location.search).getAll('response_id');
    if (links.length > 1 || (links.length === 1 && (!links[0] || links[0].length > 128))) {
      setSelectorAbsent(false); setSelectorError(true); setSelector(null); setSelection(''); setSelecting(false); return;
    }
    const linked = links[0];
    if (linked !== undefined && linked !== current.current) {
      epoch.current++; current.current = '';
      setSelection(''); setHistory(null); setDraft(''); setAttempt(null);
    }
    getRequestThreadSelector(requestId, linked).then(value => {
      if (!live || !alive()) return;
      setSelectorAbsent(false); setSelector({ ...value });
      // A deep link never falls back to another response.
      setSelection(previous => {
        const wanted = linked ?? (value.side === 'seller' ? value.threads[0]?.response_id ?? '' : previous);
        return value.threads.some(t => t.response_id === wanted) ? wanted : '';
      });
    }).catch(error => {
      if (live && alive()) {
        const status = (error as { response?: { status?: number } }).response?.status;
        setSelectorAbsent(status === 403 || status === 404);
        setSelectorError(status !== 403 && status !== 404);
        setSelector(null); setSelection(''); setHistory(null);
      }
    }).finally(() => { if (live && alive()) setSelecting(false); });
    return () => { live = false; };
  }, [requestId, quoteRevision, reload, navigationRevision, locationRevision]);
  useEffect(() => {
    if (!selection || !selector?.threads.some(t => t.response_id === selection)) return;
    let live = true;
    const admitted = epoch.current;
    setReading(true); setHistory(null); setReadError(false);
    getRequestThreadMessages(requestId, selection).then(value => {
      if (live && alive() && admitted === epoch.current) setHistory(value);
    }).catch(() => { if (live && alive() && admitted === epoch.current) setReadError(true); })
      .finally(() => { if (live && alive() && admitted === epoch.current) setReading(false); });
    return () => { live = false; };
  }, [selection, selector]);
  const closed = ['closed', 'expired', 'fulfilled'].includes(requestStatus);
  const closedWithoutBuyerThreads = closed && selector?.side === 'buyer' && selector.threads.length === 0;
  const selectedThread = selector?.threads.find(t => t.response_id === selection);
  const allowed = !selecting && !reading && !closed && selector?.availability === 'enabled' && selectedThread?.can_send === true && history?.can_send === true && !readError;
  function changeThread(value: string) {
    const url = new URL(window.location.href);
    if (value) url.searchParams.set('response_id', value); else url.searchParams.delete('response_id');
    window.history.replaceState(window.history.state, '', url);
    // Departure hides history immediately; pending commands retain their original target.
    epoch.current++; current.current = value; setHistory(null); setDraft(''); setAttempt(null); setSelection(value);
  }
  async function execute(mode: 'send' | 'retry' | 'check') {
    if (!alive() || !selection || attempt?.busy || !history || (mode !== 'check' && !allowed)) return;
    editGeneration.current++;
    const saved = pending.current.get(selection);
    if (saved?.busy || (mode === 'send' && saved)) return;
    const next: Attempt = saved ?? { command: { response_id: selection, client_message_nonce: crypto.randomUUID(), content: draft }, state: 'unknown', busy: false };
    if (mode !== 'send' && !saved) return;
    if (mode === 'send' && (!draft.trim() || draft.length > 5000)) return;
    // A refused retry cannot erase uncertainty from an earlier dispatched attempt.
    const neverDispatched = !saved || saved.state === 'local_not_sent';
    const flight = Symbol(); next.flight = flight;
    next.state = 'unknown'; next.busy = true; pending.current.set(selection, next); setAttempt({ ...next }); setNotice('');
    const admitted = epoch.current;
    const matches = () => next.flight === flight && alive() && admitted === epoch.current && current.current === next.command.response_id;
    try {
      const received = await (mode === 'check' ? reconcileRequestThreadMessage(requestId, next.command) : sendRequestThreadMessage(requestId, next.command, () => {
        const now = authority.current;
        if (!matches() || ['closed', 'expired', 'fulfilled'].includes(currentStatus.current) || now.selecting || now.reading || now.readError || now.selector?.availability !== 'enabled' || !now.selector.threads.some(t => t.response_id === next.command.response_id && t.can_send === true) || now.history?.can_send !== true || now.history.request_id !== requestId || now.history.response_id !== next.command.response_id) throw new LocalAdmissionRefused('Conversation changed');
      }));
      if (!matches()) return;
      // Validate alternative transports through the same strict scoped parser.
      const result = parseRequestCommandResult(received, requestId, next.command);
      if (result.request_id !== requestId || result.response_id !== next.command.response_id || result.client_message_nonce !== next.command.client_message_nonce || (next.digest && next.digest !== result.command_digest)) throw new Error('Unmatched result');
      next.digest = result.command_digest; next.state = result.state;
      if (['sent', 'held', 'clarification_requested', 'refused', 'unusable'].includes(result.state)) {
        pending.current.delete(selection);
        if (result.state === 'sent') setDraft('');
        if (result.state === 'sent' && result.message) setHistory(old => old ? { ...old, items: [...old.items.filter(m => m.id !== result.message!.id), result.message!] } : old);
        // Completed attempts release pending lock; unsent drafts stay editable in the box.
        setAttempt(null); setNotice(resultText[result.state]);
      } else { next.busy = false; setAttempt({ ...next }); }
    } catch (error) {
      if (!matches()) return;
      next.state = error instanceof LocalAdmissionRefused && neverDispatched ? 'local_not_sent' : 'unknown'; next.busy = false; setAttempt({ ...next });
      const response = (error as { response?: { status?: number; data?: { detail?: unknown } } }).response;
      if (mode === 'check' && response?.status === 404 && response.data?.detail === 'command_not_found') setNotice('No record of this attempt was found. Delivery is not confirmed. You can retry this same message.');
      else if (response?.status === 409) setNotice('The service refused this attempt. Sending is not confirmed. Check the result before trying again.');
      else if ([401, 403, 404, 410].includes(response?.status ?? 0)) {
        setHistory(null); setReadError(true); setNotice('This conversation is unavailable. Delivery is not confirmed.');
      } else if (response?.status === 429) setNotice('Too many attempts. Wait before checking the result. Delivery is not confirmed.');
    } finally {
      if (next.flight === flight) {
        next.busy = false;
        // Settlement releases only this attempt's live flight. A retired visit's
        // result stays unknown; the current visit must explicitly read/check it.
        if (alive() && current.current === next.command.response_id && pending.current.get(next.command.response_id) === next) setAttempt({ ...next });
      }
      // A late result cannot change another thread, including a later visit to the same one.
    }
  }
  async function loadMore() {
    if (!history?.next_cursor || reading || !alive()) return;
    const admitted = epoch.current; setReading(true);
    editGeneration.current++;
    try {
      const page = await getRequestThreadMessages(requestId, selection, history.next_cursor);
      if (alive() && admitted === epoch.current) setHistory(old => old ? { ...page, items: [...old.items, ...page.items.filter(m => !old.items.some(x => x.id === m.id))] } : page);
    } catch { if (alive() && admitted === epoch.current) setReadError(true); }
    finally { if (alive() && admitted === epoch.current) setReading(false); }
  }
  if (selectorAbsent) return null;
  return <section aria-labelledby={PRIVATE_CONVERSATION_HEADING_ID} className="mb-6 rounded-xl border border-gray-200 p-6 space-y-4">
    <h2 ref={headingRef} id={PRIVATE_CONVERSATION_HEADING_ID} tabIndex={-1} className="scroll-mt-24 text-lg font-semibold text-gray-900">Private conversation</h2>
    {recovery.message && <p role="status">{recovery.message}</p>}
    {recovery.reportControl}
    {!closedWithoutBuyerThreads && <p className="text-sm text-gray-600">Messages are checked before sending. You can read approved messages here.</p>}
    {selectorError ? <><p role="alert">Private conversations are currently unavailable.</p><button className={button} onClick={refresh}>Reload conversations</button></> : !selector ? <p role="status">Loading conversations…</p> : closedWithoutBuyerThreads ? (
      requestStatus === 'closed' ? (
        <p role="status">
          {buyerReplyCount === 0 ? <>
            <span>No suppliers replied.</span>{' '}
            This request is closed, so no new replies can arrive. To ask again,{' '}
            <Link href="/requests/new" className="text-[#3F51B5] underline">post a new data request</Link>.
          </> : <>
            {buyerReplyCount !== undefined && 'Read supplier replies in the response list below. '}
            No private messages are available here.
          </>}
        </p>
      ) : <p role="status">This request is {requestStatus}. New private messages cannot be sent. No private conversation history is available to you.</p>
    ) : <>
      {selector.side === 'buyer' && selector.threads.length > 0 && <p className="text-sm text-gray-600">Choose a response to read its private conversation history.</p>}
      {selector.side === 'buyer' ? <label className="block text-sm font-medium">Response for private conversation<select aria-label="Response for private conversation" className="block w-full rounded-lg border border-gray-300 p-2 mt-1" value={selection} onChange={e => changeThread(e.target.value)}><option value="">Choose a response</option>{selector.threads.map((t, i) => <option key={t.response_id} value={t.response_id}>{formatResponseOptionLabel(i, t.response_id, responseSummaries?.[t.response_id])}</option>)}</select></label> : <p className="text-sm">Your response conversation</p>}
      {!selecting && selector.threads.length === 0 && (
        <p role="status">
          No private conversations are available to you.
          {selector.availability === 'enabled' && ['open', 'matched', 'responses_received'].includes(requestStatus)
            && ' Available conversations will appear with the corresponding response.'}
        </p>
      )}
      {closed ? <p role="status">This request is {requestStatus}. New messages cannot be sent.{selector.side === 'buyer' && selector.threads.length > 0 && ' You can still read existing history for available responses.'}</p>
        : selector.availability === 'off' ? <p role="status">Private messaging is turned off for this request. You can still read any available conversations.</p>
        : selector.availability !== 'enabled' && <p role="status">Sending private messages is unavailable right now. Check this page again for updates.</p>}
      {selection && <>
        {reading && <p role="status">Loading messages…</p>}
        {readError && <p role="alert">Messages could not be loaded. This does not confirm whether your last message was sent.</p>}
        <button type="button" className={button} onClick={refresh}>Refresh conversation</button>
        {history && <RecoveryRenderBoundary resetKey={history} onFailure={() => { setRenderFailed(true); if (recovery.attempt) void recovery.attempt.stop("failed"); }}><RecoveryDisplayBoundary attempt={recovery.attempt} display={recovery.progress?.display} installed={history}><ol aria-label="Private messages" className="space-y-3">{history.items.map(m => <li key={m.id} className="rounded-lg bg-gray-50 p-3"><span className="text-xs font-medium text-gray-500">{m.role === 'system' ? 'Update' : m.role === selector.side ? 'You' : 'Other participant'}</span><p className="whitespace-pre-wrap text-sm text-gray-800">{m.content}</p></li>)}</ol>{!history.items.length && <p>No messages in this conversation.</p>}{history.next_cursor && <button className={button} disabled={reading} onClick={loadMore}>Load more messages</button>}</RecoveryDisplayBoundary></RecoveryRenderBoundary>}
        {!selecting && !reading && !readError && !closed && selector.availability === 'enabled'
          && (selectedThread?.can_send === false || history?.can_send === false) && (
            <p role="status">This response isn&apos;t accepting new messages. Refresh the conversation to check for changes. {selector.side === 'buyer' && <a href="/find-data" className="underline">Browse data</a>}</p>
          )}
        <form aria-label="Private message" onSubmit={e => { e.preventDefault(); void execute('send'); }} className="space-y-3">
          <label htmlFor="private-request-message" className="block text-sm font-medium">Private message for selected response</label>
          <textarea id="private-request-message" rows={4} maxLength={5000} value={draft} readOnly={!!attempt} onChange={e => { editGeneration.current++; setDraft(e.target.value); }} className="w-full rounded-lg border border-gray-300 p-3 focus:ring-2 focus:ring-[#3F51B5]" />
          {!attempt && <button type="submit" className={`${button} bg-[#3F51B5] text-white`} disabled={!allowed || !draft.trim()}>Send private message</button>}
        </form>
        {attempt && <><p role="status" tabIndex={-1} ref={resultFocus}>{attempt.busy ? 'Checking message… Delivery is not confirmed.' : resultText[attempt.state]}</p><p className="text-sm text-gray-600">Leaving or reloading this page loses the saved attempt. Return to the conversation history to check delivery; messages are never resent automatically.</p>{attempt.state !== 'local_not_sent' && <button type="button" className={button} disabled={attempt.busy || !history || reading || selecting} onClick={() => void execute('check')}>Check message result</button>}{['unknown', 'processing_failed', 'local_not_sent'].includes(attempt.state) && <button type="button" className={button} disabled={attempt.busy || !allowed} onClick={() => void execute('retry')}>Retry same message</button>}</>}
        {notice && <p role="status" tabIndex={-1} ref={resultFocus}>{notice}</p>}
      </>}
    </>}
  </section>;
}
