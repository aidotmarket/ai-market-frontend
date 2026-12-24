'use client';

import { customerRefusal, INQUIRY_REFUSALS, customerActionError } from '@/lib/customerMessages';
import { useEffect, useState, useCallback, useRef, useSyncExternalStore, use } from 'react';
import { flushSync } from 'react-dom';
import Link from 'next/link';
import { getConversation, replyToConversation } from '@/api/conversations';
import { useConversationPoll } from '@/hooks/useConversationPoll';
import { authSessionIdentity, useAuthStore } from '@/store/auth';
import {
  accessTokenSessionClaims, authSessionOwner, installAuthSessionOwnerSignals, subscribeAuthSessionOwner,
} from '@/lib/auth-session-owner';
import ConversationThread from '@/components/ConversationThread';
import BuyerPrivateInquiryHistory from '@/components/BuyerPrivateInquiryHistory';
import type { ConversationDetail, ConversationMessage } from '@/types';
import { isConversationAccessLoss } from '@/lib/conversationAccess';
import { mergeConversationMessages } from '@/lib/conversationMessages';
import { isInquiryCommandId, REPLY_MEDIATION_DISCLOSURE } from '@/api/inquiry-reply-command';
import { inquiryReplyRole, useInquiryReplyRecovery } from '@/hooks/useInquiryReplyRecovery';

interface Props {
  params: Promise<{ id: string }>;
}

const UNCONFIRMED_REPLY = 'Reply is unconfirmed. Check the reply before sending another.';
const DUPLICATE_WARNING = 'The earlier reply may already have been sent. Sending a new reply could create a duplicate.';

const CLOSED_STATUSES: ReadonlySet<ConversationDetail['status']> = new Set(['closed', 'resolved']);

/** True when the person is already typing in another field, which must keep its focus. */
function isEditingElsewhere(field: HTMLElement): boolean {
  const current = document.activeElement;
  if (!(current instanceof HTMLElement) || current === field || current === document.body) return false;
  return current.isContentEditable || current instanceof HTMLTextAreaElement || current instanceof HTMLSelectElement
    || current instanceof HTMLInputElement && !['button', 'submit', 'reset', 'checkbox', 'radio', 'image', 'file', 'range', 'color']
      .includes(current.type);
}

/**
 * Keep the newest message and the reply box visible without a jump: scroll the
 * message list to its end, then scroll the page only when the box sits outside
 * the visible area (on a phone that area shrinks when the keyboard opens).
 */
function revealReplyBox(field: HTMLElement, messageList: HTMLElement | null) {
  if (messageList) messageList.scrollTop = messageList.scrollHeight;
  const viewport = window.visualViewport;
  const top = viewport?.offsetTop ?? 0;
  const bottom = top + (viewport?.height ?? window.innerHeight);
  const box = field.getBoundingClientRect();
  if (box.top < top || box.bottom > bottom) field.scrollIntoView({ block: 'end', inline: 'nearest' });
}

function isInquiryBuyer(conversation: ConversationDetail, id: string, userId: string): boolean {
  return conversation.id === id && conversation.buyer_id === userId && conversation.seller_id !== userId;
}

export default function ConversationDetailPage({ params }: Props) {
  const { id: routeId } = use(params);
  const lowerId = routeId.toLowerCase();
  const id = isInquiryCommandId(lowerId) ? lowerId : routeId;
  const owner = useAuthStore(authSessionIdentity);
  const visitRef = useRef({ id, owner, sequence: 0 });
  const [, notify] = useState(0);
  if (visitRef.current.owner !== owner || visitRef.current.id !== id) {
    visitRef.current = { id, owner, sequence: visitRef.current.sequence + 1 };
  }
  const visit = visitRef.current;
  // Retire before React commits, including a batched A -> B -> A transition.
  useEffect(() => useAuthStore.subscribe((state) => {
    const next = authSessionIdentity(state);
    if (visitRef.current.owner !== next) {
      visitRef.current = { ...visitRef.current, owner: next, sequence: visitRef.current.sequence + 1 };
      notify((value) => value + 1);
    }
  }), []);
  const isCurrent = useCallback(() => visit.owner !== null && visitRef.current === visit
    && authSessionIdentity(useAuthStore.getState()) === visit.owner, [visit]);
  return owner ? <ConversationView key={`${id}:${visit.sequence}`} id={id} actor={owner} isCurrent={isCurrent} /> : null;
}

function ConversationView({ id, actor, isCurrent }: { id: string; actor: string; isCurrent: () => boolean }) {
  const { user, token, isAuthenticated } = useAuthStore();
  const privateHistoryEnabled = process.env.NEXT_PUBLIC_INQUIRY_PRIVATE_HISTORY_ENABLED === 'true';
  const keyedRepliesEnabled = process.env.NEXT_PUBLIC_INQUIRY_WEB_REPLY_COMMAND_ENABLED === 'true';
  const generation = useSyncExternalStore(subscribeAuthSessionOwner, authSessionOwner, authSessionOwner);
  const [verifiedOwner, setVerifiedOwner] = useState<number | null>(null);

  const [conversation, setConversation] = useState<ConversationDetail | null>(null);
  const [messages, setMessages] = useState<ConversationMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [replyText, setReplyText] = useState('');
  const [replying, setReplying] = useState(false);

  // Determine if viewer is buyer or seller
  const viewerRole = user?.id === conversation?.seller_id ? 'seller' : 'buyer';

  const [replyError, setReplyError] = useState('');
  const [accepted, setAccepted] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [privateDetail, setPrivateDetail] = useState<{ version: number; owner: number } | null>(null);
  const active = useRef(false);
  const sending = useRef(false);
  const readVersion = useRef(0);
  const statusVersion = useRef(0);
  const privateAccessVersion = useRef(0);
  const draftRevision = useRef(0);
  const replyField = useRef<HTMLInputElement>(null);
  const messageList = useRef<HTMLDivElement>(null);
  const focusDecided = useRef(false);
  const stopKeyboardWatch = useRef(() => {});
  const clearDraft = useCallback((revision?: number) => {
    if (revision === undefined || revision === draftRevision.current) setReplyText('');
  }, []);

  const handleNewMessages = useCallback((newMsgs: ConversationMessage[], status: ConversationDetail['status']) => {
    if (!active.current || !isCurrent()) return;
    statusVersion.current += 1;
    setMessages((prev) => mergeConversationMessages(prev, newMsgs));
    setConversation((prev) => prev ? { ...prev, status } : prev);
  }, [isCurrent]);

  const lastMsgTime = messages.length > 0 ? messages[messages.length - 1].created_at : null;
  const revokePrivateHistory = useCallback(() => {
    privateAccessVersion.current += 1;
    // Unmount the plaintext and abort its read before any other completion can commit.
    flushSync(() => setPrivateDetail(null));
  }, []);
  const { updateSince } = useConversationPoll(conversation ? id : null, lastMsgTime, handleNewMessages,
    isCurrent, privateHistoryEnabled ? revokePrivateHistory : undefined, keyedRepliesEnabled ? actor : undefined);

  const refresh = useCallback(async (allowPrivateHistory = true, signal?: AbortSignal) => {
    const historyOwner = authSessionOwner();
    const scoped = keyedRepliesEnabled || !!signal;
    const isCurrentRead = () => !signal?.aborted && active.current && isCurrent()
      && (!scoped || historyOwner === authSessionOwner());
    if (!isCurrentRead()) return null;
    const version = ++readVersion.current;
    const statusAtStart = statusVersion.current;
    const accessAtStart = privateAccessVersion.current;
    const isCurrentHistoryOwner = () => privateHistoryEnabled && active.current && isCurrent()
      && authSessionOwner() === historyOwner;
    setRefreshing(true);
    try {
      const data = scoped ? await getConversation(id, signal, { actor, isCurrent: isCurrentRead })
        : await getConversation(id, signal);
      if (!isCurrentRead() || version !== readVersion.current) return null;
      if (scoped && (!inquiryReplyRole(data, id, actor) || !Array.isArray(data.messages))) return null;
      if (keyedRepliesEnabled) setVerifiedOwner(historyOwner);
      if (allowPrivateHistory && isCurrentHistoryOwner() && accessAtStart === privateAccessVersion.current) {
        const { user, isAuthenticated } = useAuthStore.getState();
        if (isAuthenticated && user?.id && isInquiryBuyer(data, id, user.id)) {
          setPrivateDetail({ version, owner: historyOwner });
        } else {
          revokePrivateHistory();
        }
      }
      setConversation((prev) => statusAtStart === statusVersion.current || !prev
        ? data : { ...data, status: prev.status });
      setMessages((prev) => mergeConversationMessages(prev, data.messages ?? []));
      const latest = (data.messages ?? []).at(-1)?.created_at;
      if (latest) updateSince(latest);
      setError('');
      setAccepted((pending) => pending && !(data.messages ?? []).some((msg) => msg.id === pending) ? pending : null);
      return data;
    } catch (err) {
      if (isCurrentRead() && isCurrentHistoryOwner() && isConversationAccessLoss(err)) revokePrivateHistory();
      if (isCurrentRead() && version === readVersion.current) setError(customerActionError("refresh your conversation"));
      return null;
    } finally {
      if (active.current && isCurrent() && version === readVersion.current) {
        setRefreshing(false);
        setLoading(false);
      }
    }
  }, [id, actor, updateSince, isCurrent, keyedRepliesEnabled, privateHistoryEnabled, revokePrivateHistory]);

  useEffect(() => {
    active.current = true;
    void refresh();
    return () => { active.current = false; readVersion.current += 1; };
  }, [refresh]);

  const initialOwner = useRef(generation);
  useEffect(() => {
    if (keyedRepliesEnabled && generation !== initialOwner.current) {
      initialOwner.current = generation;
      void refresh(false);
    }
  }, [generation, keyedRepliesEnabled, refresh]);

  useEffect(() => {
    if (accepted && messages.some((message) => message.id === accepted)) {
      setAccepted(null);
      setError('');
    }
  }, [accepted, messages]);

  const readReplyThread = useCallback((signal: AbortSignal) => refresh(false, signal), [refresh]);
  const hasVerifiedActor = verifiedOwner === generation && accessTokenSessionClaims(token)?.sub === actor;
  const replyRole = isAuthenticated && (!keyedRepliesEnabled || hasVerifiedActor)
    ? inquiryReplyRole(conversation, id, actor) : null;
  const recovery = useInquiryReplyRecovery({
    enabled: keyedRepliesEnabled, actor, inquiryId: id, role: replyRole, generation, messages,
    isCurrent, readThread: readReplyThread,
    clearDraft, onAccessLost: privateHistoryEnabled ? revokePrivateHistory : undefined,
  });
  const needsOwnerSignals = keyedRepliesEnabled || recovery.status !== null;
  useEffect(() => {
    if (needsOwnerSignals) return installAuthSessionOwnerSignals();
  }, [needsOwnerSignals]);
  const content = replyText.trim();
  const mayReply = !!conversation && !CLOSED_STATUSES.has(conversation.status) && replyRole !== null
    && recovery.ready && !recovery.status && !replying && !accepted;

  // Once per opened thread, when it first shows: put the cursor in the reply box.
  // Later reads, polls and sends never move focus again.
  useEffect(() => {
    if (focusDecided.current || loading || !conversation) return;
    focusDecided.current = true;
    const field = replyField.current;
    if (!mayReply || !field || field.disabled || isEditingElsewhere(field)) return;
    field.focus({ preventScroll: true });
    revealReplyBox(field, messageList.current);
    // A phone keyboard opens after focus and shrinks the visible area.
    const viewport = window.visualViewport;
    if (!viewport) return;
    const onResize = () => { if (document.activeElement === field) revealReplyBox(field, messageList.current); };
    viewport.addEventListener('resize', onResize);
    const stop = window.setTimeout(() => stopKeyboardWatch.current(), 1000);
    stopKeyboardWatch.current = () => {
      window.clearTimeout(stop);
      viewport.removeEventListener('resize', onResize);
      stopKeyboardWatch.current = () => {};
    };
  }, [loading, conversation, mayReply]);
  useEffect(() => () => stopKeyboardWatch.current(), []);
  const abandonRecovery = recovery.status && recovery.status !== 'sending' && (
    <div>
      <p>{DUPLICATE_WARNING}</p>
      <button onClick={recovery.abandon} disabled={!recovery.canAbandon}>Abandon reply recovery</button>
    </div>
  );
  const abandonedNotice = recovery.abandoned && <p role="status">Reply recovery ended. {DUPLICATE_WARNING}</p>;

  const handleReply = async () => {
    if (!active.current || !isCurrent() || sending.current || accepted || !content || !conversation
      || !recovery.ready || recovery.status || recovery.busy) return;
    if (keyedRepliesEnabled) {
      recovery.submit(content, draftRevision.current, messages);
      return;
    }
    const replyOwner = authSessionOwner();
    const accessAtSend = privateAccessVersion.current;
    const isCurrentReply = () => active.current && isCurrent();
    sending.current = true;
    setReplying(true);
    setReplyError('');
    try {
      const ack = await replyToConversation(id, content, viewerRole);
      if (!ack.success) throw new Error('Reply not accepted');
      if (!isCurrentReply()) return;
      setAccepted(ack.message_id);
      setReplyText('');
      // Reconcile the accepted write under current authorization. Private history
      // also requires the reply's session generation and access to still be current.
      await refresh(replyOwner === authSessionOwner() && accessAtSend === privateAccessVersion.current);
    } catch (err) {
      if (isCurrentReply()) {
        if (privateHistoryEnabled && replyOwner === authSessionOwner() && isConversationAccessLoss(err)) {
          revokePrivateHistory();
        }
        setReplyError(customerRefusal(err, INQUIRY_REFUSALS, customerActionError("send your reply")));
      }
    } finally {
      if (isCurrentReply()) {
        sending.current = false;
        setReplying(false);
      }
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-[#3F51B5] border-t-transparent" />
      </div>
    );
  }

  if (!conversation) {
    return (
      <div className="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
        {error || 'Conversation not found.'}
        {recovery.status && <p role="status">{UNCONFIRMED_REPLY}</p>}
        {abandonRecovery}
        {abandonedNotice}
        <button onClick={() => void refresh()} disabled={refreshing}>Refresh conversation</button>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-6">
        <Link
          href={viewerRole === 'seller' ? '/dashboard/seller/inquiries' : '/dashboard/inquiries'}
          className="text-sm text-[#3F51B5] hover:underline"
        >
          &larr; Back to inquiries
        </Link>
      </div>

      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-900">{conversation.listing_title}</h1>
        <p className="text-sm text-gray-500 mt-1">
          Inquiry started {new Date(conversation.created_at).toLocaleDateString()}
        </p>
        <p className="text-sm text-gray-500">Status: {conversation.status.replaceAll('_', ' ')}</p>
      </div>

      {privateHistoryEnabled && privateDetail !== null && isAuthenticated && isCurrent()
        && user?.id && isInquiryBuyer(conversation, id, user.id) && (
          <BuyerPrivateInquiryHistory key={privateDetail.version} id={id} buyerId={user.id}
            detailOwner={privateDetail.owner} isCurrent={isCurrent} />
      )}

      <div className="rounded-xl border border-gray-200 p-6">
        <div ref={messageList} className="max-h-[60vh] overflow-y-auto mb-4">
          <ConversationThread messages={messages} viewerRole={viewerRole} />
        </div>

        {(conversation.status === 'escalated' || conversation.status === 'awaiting_seller') && viewerRole === 'buyer' && (
          <div className="rounded-lg bg-yellow-50 border border-yellow-200 px-3 py-2 mb-3">
            <p className="text-sm text-yellow-800">
              Escalated to seller - you&apos;ll be notified when they respond.
            </p>
          </div>
        )}

        {accepted && <p role="status">Reply accepted. Waiting to refresh the server thread.</p>}
        {recovery.status === 'accepted' && <p role="status">Reply accepted. Waiting to refresh the server thread.</p>}
        {recovery.status === 'unconfirmed' && <p role="status">{UNCONFIRMED_REPLY}</p>}
        {recovery.status === 'conflict' && <p role="status">This attempt is linked to a different reply. Your draft is still here.</p>}
        {recovery.receiptStatus === 'missing' && <p role="status">No receipt was found. The earlier reply may still appear.</p>}
        {recovery.receiptStatus === 'unavailable' && <p role="status">The reply receipt could not be checked.</p>}
        {recovery.receiptStatus === 'access-lost' && <p role="status">This session could not access the reply receipt.</p>}
        {(recovery.status === 'accepted' || recovery.status === 'unconfirmed') && (
          <button onClick={recovery.check} disabled={recovery.busy || !replyRole}>Check reply</button>
        )}
        {recovery.canRetry(content) && (
          <button onClick={() => recovery.retry(content)} disabled={recovery.busy || !replyRole}>Retry original reply</button>
        )}
        {abandonRecovery}
        {abandonedNotice}
        {recovery.mediated && <p role="status">{REPLY_MEDIATION_DISCLOSURE}</p>}
        {error && <p role="alert">{error}</p>}
        {((accepted || error) && !recovery.status || keyedRepliesEnabled && !replyRole) && (
          <button onClick={() => void refresh()} disabled={refreshing}>Refresh conversation</button>
        )}
        {(replyError || recovery.feedback) && <p role="alert">{replyError || recovery.feedback}</p>}
        <div className="flex gap-2">
          <input
            ref={replyField}
            type="text"
            disabled={replying || !!accepted}
            value={replyText}
            onChange={(e) => {
              draftRevision.current += 1;
              setReplyText(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
              if (e.key === 'Enter' && !e.shiftKey) void handleReply();
            }}
            placeholder={`Reply as ${viewerRole}...`}
            className="flex-1 rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5] focus:border-transparent"
          />
          <button
            onClick={handleReply}
            disabled={replying || !!accepted || !content || !recovery.ready || !!recovery.status || recovery.busy
              || (keyedRepliesEnabled && !replyRole)}
            className="rounded-lg bg-[#3F51B5] px-4 py-2 text-sm font-medium text-white hover:bg-[#3545a0] disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {replying || recovery.status === 'sending' ? 'Sending...' : 'Reply'}
          </button>
        </div>
      </div>
    </div>
  );
}
