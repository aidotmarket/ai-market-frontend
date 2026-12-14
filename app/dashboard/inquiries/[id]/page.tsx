'use client';

import { customerRefusal, INQUIRY_REFUSALS, customerActionError } from '@/lib/customerMessages';
import { useEffect, useState, useCallback, useRef, use } from 'react';
import { flushSync } from 'react-dom';
import Link from 'next/link';
import { getConversation, replyToConversation } from '@/api/conversations';
import { useConversationPoll } from '@/hooks/useConversationPoll';
import { authSessionIdentity, useAuthStore } from '@/store/auth';
import { authSessionOwner } from '@/lib/auth-session-owner';
import ConversationThread from '@/components/ConversationThread';
import BuyerPrivateInquiryHistory from '@/components/BuyerPrivateInquiryHistory';
import type { ConversationDetail, ConversationMessage } from '@/types';
import { isConversationAccessLoss } from '@/lib/conversationAccess';
import { mergeConversationMessages } from '@/lib/conversationMessages';

interface Props {
  params: Promise<{ id: string }>;
}

function isInquiryBuyer(conversation: ConversationDetail, id: string, userId: string): boolean {
  return conversation.id === id && conversation.buyer_id === userId && conversation.seller_id !== userId;
}

export default function ConversationDetailPage({ params }: Props) {
  const { id } = use(params);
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
  return owner ? <ConversationView key={`${id}:${visit.sequence}`} id={id} isCurrent={isCurrent} /> : null;
}

function ConversationView({ id, isCurrent }: { id: string; isCurrent: () => boolean }) {
  const { user, isAuthenticated } = useAuthStore();
  const privateHistoryEnabled = process.env.NEXT_PUBLIC_INQUIRY_PRIVATE_HISTORY_ENABLED === 'true';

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
    isCurrent, privateHistoryEnabled ? revokePrivateHistory : undefined);

  const refresh = useCallback(async (allowPrivateHistory = true) => {
    if (!active.current || !isCurrent()) return;
    const version = ++readVersion.current;
    const statusAtStart = statusVersion.current;
    const historyOwner = authSessionOwner();
    const accessAtStart = privateAccessVersion.current;
    const isCurrentHistoryOwner = () => privateHistoryEnabled && active.current && isCurrent()
      && authSessionOwner() === historyOwner;
    setRefreshing(true);
    try {
      const data = await getConversation(id);
      if (!active.current || !isCurrent() || version !== readVersion.current) return;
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
    } catch (err) {
      if (isCurrentHistoryOwner() && isConversationAccessLoss(err)) revokePrivateHistory();
      if (active.current && isCurrent() && version === readVersion.current) setError(customerActionError("refresh your conversation"));
    } finally {
      if (active.current && isCurrent() && version === readVersion.current) {
        setRefreshing(false);
        setLoading(false);
      }
    }
  }, [id, updateSince, isCurrent, privateHistoryEnabled, revokePrivateHistory]);

  useEffect(() => {
    active.current = true;
    void refresh();
    return () => { active.current = false; readVersion.current += 1; };
  }, [refresh]);

  useEffect(() => {
    if (accepted && messages.some((message) => message.id === accepted)) {
      setAccepted(null);
      setError('');
    }
  }, [accepted, messages]);

  const handleReply = async () => {
    if (!active.current || !isCurrent() || sending.current || accepted || !replyText.trim() || !conversation) return;
    const replyOwner = authSessionOwner();
    const accessAtSend = privateAccessVersion.current;
    const isCurrentReply = () => active.current && isCurrent();
    sending.current = true;
    setReplying(true);
    setReplyError('');
    try {
      const ack = await replyToConversation(id, replyText.trim(), viewerRole);
      if (!ack.success) throw new Error('Reply not accepted');
      if (!isCurrentReply()) return;
      setAccepted(ack.message_id);
      setReplyText('');
      // Reconcile the accepted write under current authorization. Private history
      // also requires the reply's session generation and access to still be current.
      await refresh(replyOwner === authSessionOwner() && accessAtSend === privateAccessVersion.current);
    } catch (err) {
      if (isCurrentReply() && (!privateHistoryEnabled || replyOwner === authSessionOwner())) {
        if (privateHistoryEnabled && isConversationAccessLoss(err)) revokePrivateHistory();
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
        <div className="max-h-[60vh] overflow-y-auto mb-4">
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
        {error && <p role="alert">{error}</p>}
        {(accepted || error) && <button onClick={() => void refresh()} disabled={refreshing}>Refresh conversation</button>}
        {replyError && <p role="alert">{replyError}</p>}
        <div className="flex gap-2">
          <input
            type="text"
            disabled={replying || !!accepted}
            value={replyText}
            onChange={(e) => setReplyText(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
              if (e.key === 'Enter' && !e.shiftKey) void handleReply();
            }}
            placeholder={`Reply as ${viewerRole}...`}
            className="flex-1 rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5] focus:border-transparent"
          />
          <button
            onClick={handleReply}
            disabled={replying || !!accepted || !replyText.trim()}
            className="rounded-lg bg-[#3F51B5] px-4 py-2 text-sm font-medium text-white hover:bg-[#3545a0] disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {replying ? 'Sending...' : 'Reply'}
          </button>
        </div>
      </div>
    </div>
  );
}
