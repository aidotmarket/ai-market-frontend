'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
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
  retryRefused?: boolean;
  conflict?: boolean;
};
type Status = 'sending' | 'unconfirmed' | 'accepted' | 'conflict';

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
  generation: number;
  messages: ConversationMessage[];
  isCurrent: () => boolean;
  readThread: (signal: AbortSignal) => Promise<ConversationDetail | null>;
  clearDraft: (revision?: number) => void;
  onAccessLost?: () => void;
}

export function useInquiryReplyRecovery({
  enabled, actor, inquiryId, role, generation, messages, isCurrent, readThread, clearDraft, onAccessLost,
}: Options) {
  const command = useRef<Command | null>(null);
  const flight = useRef<{ controller: AbortController; generation: number; writing: boolean } | null>(null);
  const restored = useRef(false);
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  const [receiptStatus, setReceiptStatus] = useState<'missing' | 'unavailable' | 'access-lost' | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [mediated, setMediated] = useState(false);
  const [abandoned, setAbandoned] = useState(false);

  useLayoutEffect(() => {
    const key = readReplyCheckpoint(actor, inquiryId);
    command.current = key ? { key } : null;
    restored.current = !!key;
    setStatus(key ? 'unconfirmed' : null);
    setReady(true);
    const unsubscribe = subscribeAuthSessionOwner(() => {
      // Let an admitted writer finish before checking its key. A reply
      // refusal can arrive after this signal, and lookup may race its commit.
      if (!flight.current?.writing) {
        flight.current?.controller.abort();
        flight.current = null;
        setBusy(false);
      }
      const pending = command.current;
      if (!pending || pending.conflict) return;
      restored.current = true;
      setReceiptStatus(null);
      setStatus(pending.messageId ? 'accepted' : 'unconfirmed');
    });
    return () => {
      unsubscribe();
      flight.current?.controller.abort();
      flight.current = null;
    };
  }, [actor, inquiryId]);

  const finish = useCallback((pending: Command) => {
    if (!finishReplyCheckpoint(actor, inquiryId, pending.key)) {
      setFeedback('Reply recovery could not be cleared. Try again.');
      return false;
    }
    command.current = null;
    restored.current = false;
    setStatus(null);
    setReceiptStatus(null);
    return true;
  }, [actor, inquiryId]);

  const reconcile = useCallback((pending: Command, messageId: string, rows: ConversationMessage[]) => {
    const message = rows.find((item) => item?.id === messageId && item.inquiry_id === inquiryId
      && item.role === role && typeof item.content === 'string' && item.content.trim().length > 0);
    if (!message || !finish(pending)) return;
    if (pending.draft) clearDraft(pending.draft.revision);
    setFeedback('');
    setMediated(!!pending.mediated || message.was_filtered === true);
  }, [inquiryId, role, finish, clearDraft]);

  const run = useCallback(async (pending: Command, action: 'submit' | 'retry' | 'check') => {
    if (!role || !isCurrent() || authSessionOwner() !== generation || flight.current
      || command.current !== pending || pending.conflict) return;
    const controller = new AbortController();
    const { signal } = controller;
    const sameCommand = () => !signal.aborted && isCurrent() && command.current === pending;
    const current = () => sameCommand() && authSessionOwner() === generation;
    const scope = { actor, isCurrent: current };
    const operation = { controller, generation, writing: action !== 'check' };
    flight.current = operation;
    restored.current = false;
    setBusy(true);
    setReceiptStatus(null);
    if (action !== 'check') setFeedback('');

    try {
      if (action !== 'check' && pending.draft) {
        const outcome = await writeInquiryReply(inquiryId, pending.key, pending.draft.content, scope, signal);
        operation.writing = false;
        if (!sameCommand()) return;
        if (outcome.kind === 'conflict') {
          pending.conflict = true;
          // A receipt for this key describes a different command. Do not
          // restore this identifier as an ordinary pending reply on reload.
          finishReplyCheckpoint(actor, inquiryId, pending.key);
          setStatus('conflict');
          return;
        }
        if (current() && 'accessLost' in outcome && outcome.accessLost) onAccessLost?.();
        if (outcome.kind === 'refused') {
          setFeedback(outcome.feedback);
          if (action === 'submit' && finish(pending)) return;
          pending.retryRefused = true;
        }
        if (!current()) return;
        if (outcome.kind === 'accepted' && !pending.draft.previous.has(outcome.messageId)) {
          pending.messageId = outcome.messageId;
          pending.mediated = outcome.mediated;
          setStatus('accepted');
        }
      }

      if (!pending.messageId) setStatus('unconfirmed');
      const receipt = pending.messageId ? { kind: 'found' as const, messageId: pending.messageId }
        : await lookupInquiryReply(inquiryId, pending.key, scope, signal);
      if (!current()) return;
      if (receipt.kind !== 'found') {
        setReceiptStatus(receipt.kind);
        if (receipt.kind === 'access-lost') onAccessLost?.();
        return;
      }
      const { messageId } = receipt;
      if (pending.draft?.previous.has(messageId)) {
        setReceiptStatus('unavailable');
        return;
      }
      // Reconcile against the exact row in the current authorized history.
      const detail = await readThread(signal);
      if (current() && inquiryReplyRole(detail, inquiryId, actor) === role && Array.isArray(detail?.messages)) {
        reconcile(pending, messageId, detail.messages);
      }
    } finally {
      if (flight.current === operation) {
        flight.current = null;
        if (!signal.aborted && isCurrent()) setBusy(false);
      }
    }
  }, [actor, inquiryId, role, generation, isCurrent, readThread, finish, reconcile, onAccessLost]);

  useEffect(() => {
    if (role && !busy && restored.current && command.current) {
      void run(command.current, 'check');
    }
  }, [role, busy, run]);

  useEffect(() => {
    const pending = command.current;
    if (enabled && role && !busy && !flight.current && pending?.messageId
      && isCurrent() && generation === authSessionOwner()) reconcile(pending, pending.messageId, messages);
  }, [enabled, role, busy, messages, isCurrent, generation, reconcile]);

  function submit(content: string, revision: number, messages: ConversationMessage[]) {
    if (!enabled || !ready || !role || !isCurrent() || generation !== authSessionOwner() || command.current || flight.current) return;
    setMediated(false);
    const key = globalThis.crypto?.randomUUID?.();
    if (!key || !saveReplyCheckpoint(actor, inquiryId, key)) {
      setFeedback(customerActionError('send your reply'));
      return;
    }
    const pending = { key, draft: { content, revision, previous: new Set(messages.map((message) => message.id)) } };
    command.current = pending;
    setAbandoned(false);
    setStatus('sending');
    void run(pending, 'submit');
  }

  return {
    ready, status, busy, feedback, mediated, receiptStatus, abandoned, submit,
    canAbandon: !busy || flight.current?.generation !== generation,
    check: () => { if (command.current) void run(command.current, 'check'); },
    canRetry: (content: string) => enabled && status === 'unconfirmed' && !!command.current?.draft
      && !command.current.retryRefused && command.current.draft.content === content,
    retry: (content: string) => {
      const pending = command.current;
      if (enabled && pending?.draft?.content === content && !pending.messageId && !pending.retryRefused) void run(pending, 'retry');
    },
    abandon: () => {
      const pending = command.current;
      if (pending && (!flight.current || flight.current.generation !== generation)
        && isCurrent() && generation === authSessionOwner() && finish(pending)) {
        flight.current?.controller.abort();
        flight.current = null;
        setBusy(false);
        setAbandoned(true);
      }
    },
  };
}
