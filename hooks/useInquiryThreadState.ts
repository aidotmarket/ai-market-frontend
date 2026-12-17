'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { getConversation } from '@/api/conversations';
import { useConversationPoll } from '@/hooks/useConversationPoll';
import { mergeConversationMessages } from '@/lib/conversationMessages';
import { customerActionError } from '@/lib/customerMessages';
import type { ConversationDetail, ConversationMessage } from '@/types';

interface RefreshContext { version: number; allowPrivateHistory: boolean; signal?: AbortSignal; isCurrentRead: () => boolean }

interface Options {
  id: string;
  isCurrent: () => boolean;
  onAccessLost?: () => void;
  pollActor?: string;
  prepareRefresh?: (allowPrivateHistory: boolean, signal?: AbortSignal) => {
    isCurrentRead: () => boolean;
    load: () => Promise<ConversationDetail>;
    onLoaded?: (data: ConversationDetail, ctx: RefreshContext) => boolean;
    onError?: (err: unknown, ctx: RefreshContext) => void;
  };
}

export function useInquiryThreadState({ id, isCurrent, onAccessLost, pollActor, prepareRefresh }: Options) {
  const [conversation, setConversation] = useState<ConversationDetail | null>(null);
  const [messages, setMessages] = useState<ConversationMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [replyText, setReplyText] = useState('');
  const [replying, setReplying] = useState(false);
  const [replyError, setReplyError] = useState('');
  const [accepted, setAccepted] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const active = useRef(false);
  const sending = useRef(false);
  const readVersion = useRef(0);
  const statusVersion = useRef(0);

  const handleNewMessages = useCallback((newMsgs: ConversationMessage[], status: ConversationDetail['status']) => {
    if (!active.current || !isCurrent()) return;
    statusVersion.current += 1;
    setMessages((prev) => mergeConversationMessages(prev, newMsgs));
    setConversation((prev) => prev ? { ...prev, status } : prev);
  }, [isCurrent]);

  const lastMsgTime = messages.length > 0 ? messages[messages.length - 1].created_at : null;
  const { updateSince } = useConversationPoll(conversation ? id : null, lastMsgTime, handleNewMessages, isCurrent, onAccessLost, pollActor);

  const refresh = useCallback(async (allowPrivateHistory = true, signal?: AbortSignal) => {
    const prepared = prepareRefresh?.(allowPrivateHistory, signal);
    const isCurrentRead = prepared?.isCurrentRead ?? (() => !signal?.aborted && active.current && isCurrent());
    if (!isCurrentRead()) return null;
    const version = ++readVersion.current;
    const statusAtStart = statusVersion.current;
    const ctx: RefreshContext = { version, allowPrivateHistory, signal, isCurrentRead };
    setRefreshing(true);
    try {
      const data = prepared ? await prepared.load() : await getConversation(id, signal);
      if (!isCurrentRead() || version !== readVersion.current) return null;
      if (prepared?.onLoaded && prepared.onLoaded(data, ctx) === false) return null;
      setConversation((prev) => statusAtStart === statusVersion.current || !prev ? data : { ...data, status: prev.status });
      setMessages((prev) => mergeConversationMessages(prev, data.messages ?? []));
      const latest = (data.messages ?? []).at(-1)?.created_at;
      if (latest) updateSince(latest);
      setError('');
      setAccepted((pending) => pending && !(data.messages ?? []).some((msg) => msg.id === pending) ? pending : null);
      return data;
    } catch (err) {
      prepared?.onError?.(err, ctx);
      if (isCurrentRead() && version === readVersion.current) setError(customerActionError('refresh your conversation'));
      return null;
    } finally {
      if (active.current && isCurrent() && version === readVersion.current) { setRefreshing(false); setLoading(false); }
    }
  }, [id, updateSince, isCurrent, prepareRefresh]);

  useEffect(() => {
    active.current = true;
    void refresh();
    return () => { active.current = false; readVersion.current += 1; };
  }, [refresh]);

  useEffect(() => {
    if (accepted && messages.some((message) => message.id === accepted)) { setAccepted(null); setError(''); }
  }, [accepted, messages]);

  return {
    conversation, messages, loading, error, replyText, setReplyText, replying, setReplying,
    replyError, setReplyError, accepted, setAccepted, refreshing, active, sending, refresh,
  };
}
