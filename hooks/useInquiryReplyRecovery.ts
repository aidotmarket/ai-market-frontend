'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { lookupInquiryReply, writeInquiryReply } from '@/api/inquiry-reply-command';
import { authSessionOwner, subscribeAuthSessionOwner } from '@/lib/auth-session-owner';
import { customerActionError } from '@/lib/customerMessages';
import { finishReplyCheckpoint, readReplyCheckpoint, saveReplyCheckpoint } from '@/lib/inquiry-reply-checkpoint';
import type { ConversationDetail, ConversationMessage } from '@/types';

type Role = 'buyer' | 'seller';
type Draft = { content: string; revision: number; previous: ReadonlySet<string> };
type Command = {
  key: string;
  draft?: Draft;
  messageId?: string;
  mediated?: boolean;
};

export function inquiryReplyRole(detail: ConversationDetail | null, inquiryId: string, actor: string): Role | null {
  if (!detail || detail.id !== inquiryId) return null;
  if (detail.buyer_id === actor && detail.seller_id !== actor) return 'buyer';
  if (detail.seller_id === actor && detail.buyer_id !== actor) return 'seller';
  return null;
}

interface Options {
  enabled: boolean;
  actor: string;
  inquiryId: string;
  role: Role | null;
  isCurrent: () => boolean;
  readThread: (signal: AbortSignal) => Promise<ConversationDetail | null>;
  clearDraft: (revision?: number) => void;
  onAccessLost?: () => void;
}

export function useInquiryReplyRecovery({
  enabled, actor, inquiryId, role, isCurrent, readThread, clearDraft, onAccessLost,
}: Options) {
  const command = useRef<Command | null>(null);
  const flight = useRef<AbortController | null>(null);
  const restored = useRef(false);
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState<'sending' | 'unconfirmed' | 'accepted' | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [mediated, setMediated] = useState(false);

  useEffect(() => {
    const key = readReplyCheckpoint(actor, inquiryId);
    command.current = key ? { key } : null;
    restored.current = !!key;
    setStatus(key ? 'unconfirmed' : null);
    setReady(true);
    const unsubscribe = subscribeAuthSessionOwner(() => {
      if (!enabled && !command.current) return;
      flight.current?.abort();
      flight.current = null;
      command.current = null;
      restored.current = false;
      setStatus(null);
      setBusy(false);
      setFeedback('');
      setMediated(false);
      clearDraft();
    });
    return () => {
      unsubscribe();
      flight.current?.abort();
      flight.current = null;
    };
  }, [actor, inquiryId, enabled, clearDraft]);

  const run = useCallback(async (pending: Command, action: 'submit' | 'retry' | 'check') => {
    if (!role || !isCurrent() || flight.current || command.current !== pending) return;
    const controller = new AbortController();
    const { signal } = controller;
    const owner = authSessionOwner();
    const current = () => !signal.aborted && isCurrent() && authSessionOwner() === owner && command.current === pending;
    const finish = () => {
      finishReplyCheckpoint(actor, inquiryId, pending.key);
      command.current = null;
      setStatus(null);
    };
    flight.current = controller;
    setBusy(true);
    setFeedback('');

    try {
      if (action !== 'check' && pending.draft) {
        const outcome = await writeInquiryReply(inquiryId, pending.key, pending.draft.content, signal);
        if (!current()) return;
        if (outcome.kind === 'refused') {
          if (outcome.accessLost) onAccessLost?.();
          setFeedback(outcome.feedback);
          if (action === 'submit') {
            finish();
            return;
          }
        }
        if (outcome.kind === 'accepted' && !pending.draft.previous.has(outcome.messageId)) {
          pending.messageId = outcome.messageId;
          pending.mediated = outcome.mediated;
          setStatus('accepted');
        }
      }

      if (!pending.messageId) setStatus('unconfirmed');
      const messageId = pending.messageId ?? await lookupInquiryReply(inquiryId, pending.key, signal);
      if (!current() || !messageId || pending.draft?.previous.has(messageId)) return;
      // Reconcile against the exact row in the current authorized history.
      const detail = await readThread(signal);
      if (!current() || inquiryReplyRole(detail, inquiryId, actor) !== role || !Array.isArray(detail?.messages)) return;
      const message = detail.messages.find((item) => item?.id === messageId && item.inquiry_id === inquiryId
        && item.role === role && typeof item.content === 'string' && item.content.trim().length > 0);
      if (!message) return;

      if (pending.draft) clearDraft(pending.draft.revision);
      setFeedback('');
      setMediated(!!pending.mediated || message.was_filtered === true);
      finish();
    } finally {
      if (flight.current === controller) {
        flight.current = null;
        if (!signal.aborted && isCurrent() && owner === authSessionOwner()) setBusy(false);
      }
    }
  }, [actor, inquiryId, role, isCurrent, readThread, clearDraft, onAccessLost]);

  useEffect(() => {
    if (role && restored.current && command.current) {
      restored.current = false;
      void run(command.current, 'check');
    }
  }, [role, run]);

  function submit(content: string, revision: number, messages: ConversationMessage[]) {
    if (!enabled || !ready || !role || !isCurrent() || command.current || flight.current) return;
    setMediated(false);
    const key = globalThis.crypto?.randomUUID?.();
    if (!key || !saveReplyCheckpoint(actor, inquiryId, key)) {
      setFeedback(customerActionError('send your reply'));
      return;
    }
    const pending = { key, draft: { content, revision, previous: new Set(messages.map((message) => message.id)) } };
    command.current = pending;
    setStatus('sending');
    void run(pending, 'submit');
  }

  return {
    ready, status, busy, feedback, mediated, submit,
    check: () => { if (command.current) void run(command.current, 'check'); },
    canRetry: (content: string) => enabled && status === 'unconfirmed' && !!command.current?.draft
      && command.current.draft.content === content,
    retry: (content: string) => {
      const pending = command.current;
      if (enabled && pending?.draft?.content === content && !pending.messageId) void run(pending, 'retry');
    },
  };
}
