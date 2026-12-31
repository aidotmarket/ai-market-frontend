'use client';

import { customerRefusal, INQUIRY_REFUSALS, INQUIRY_UNAVAILABLE, customerActionError } from '@/lib/customerMessages';
import { useState, useCallback, useContext, useEffect, useRef, useLayoutEffect } from 'react';
import Link from 'next/link';
import { authSessionOwner, subscribeAuthSessionOwner } from '@/lib/auth-session-owner';
import { authSessionIdentity, useAuthStore } from '@/store/auth';
import { useToast } from '@/components/Toast';
import { createInquiry, getConversation, replyToConversation } from '@/api/conversations';
import {
  createAnonymousSession,
  isTicketStatusEvent,
  readAnonymousMessageStream,
  sendAnonymousMessage,
} from '@/api/anonymousChat';
import { useConversationPoll } from '@/hooks/useConversationPoll';
import ConversationThread from '@/components/ConversationThread';
import type { ConversationDetail, ConversationMessage } from '@/types';
import { mergeConversationMessages } from '@/lib/conversationMessages';
import { useEvaluationQuestion } from '@/components/listings/BuyerListingDisplay';
import { useAllAILocale } from '@/components/allai/AllAIContext';
import AllAIMarkdown from '@/components/allai/AllAIMarkdown';
import { registerListingWidgetDraft, takeListingSellerDraft } from '@/lib/continuity/listing-seller-draft';
import { PublicListingLinks, SellerQuestionButton, SellerQuestionChoice, sellerQuestionFailure, sellerQuestionLengthIssue, type ListingInformationLinks } from '@/components/ListingSellerQuestion';
import { ListingContinuity } from '@/lib/continuity/listing';
import SealedListingQuestions from '@/components/SealedListingQuestions';
import {
  anonymousAllAIResources,
  isAnonymousSafeOutcome,
  isListingSellerFallback,
  type AnonymousSafeOutcome,
} from '@/lib/i18n/anonymous-allai';

interface Props extends ListingInformationLinks {
  listingId: string;
  listingSlug: string;
  listingTitle: string;
}

const ANONYMOUS_WAIT_NOTICE_DELAY_MS = 8_000;
const ANONYMOUS_ATTEMPT_DEADLINE_MS = 45_000;

interface AnonymousAttemptResource<T> {
  attemptId: number;
  value: T;
}

interface AnonymousInquiryMessage extends ConversationMessage {
  safeOutcome?: AnonymousSafeOutcome;
  sellerQuestion?: string;
  sellerDraftRevision?: number;
}

// A listing is a separate public attempt/session as well as a private visit.
export default function InquiryWidget(props: Props) {
  const admission = useContext(ListingContinuity);
  const listingKey = JSON.stringify([props.listingId, props.listingSlug]);
  const [hadContinuityProvider, setHadContinuityProvider] = useState(false);
  if (admission !== undefined && !hadContinuityProvider) setHadContinuityProvider(true);
  const ordinary = (initialQuestion?: string) => <ListingInquiryWidget key={listingKey} {...props} initialQuestion={initialQuestion} />;
  if (admission !== undefined || hadContinuityProvider) {
    return <SealedListingQuestions key={listingKey} admission={admission ?? null} ordinary={ordinary} {...props} />;
  }
  return ordinary();
}

function ListingInquiryWidget({ listingId, listingSlug, listingTitle, schemaHref, documentationHref, sampleHref, initialQuestion }: Props & { initialQuestion?: string }) {
  const { isAuthenticated } = useAuthStore();
  const { toast } = useToast();
  const locale = useAllAILocale();
  const resources = anonymousAllAIResources(locale);
  const recovery = resources.listingRecovery;
  const scope = { listingId, destination: `/listings/${encodeURIComponent(listingSlug)}` };

  const [question, setQuestion] = useState(initialQuestion ?? '');
  const draftRevision = useRef(0);
  const questionField = useRef<HTMLTextAreaElement>(null);
  const replyField = useRef<HTMLInputElement>(null);
  const [sellerChoice, setSellerChoice] = useState<string | null>(null);
  const [restoredQuestion, setRestoredQuestion] = useState<string | null>(null);
  const blockedQuestions = useRef(new Set<string>());
  const privateQuestions = useRef(new Set<string>());
  const [sellerUnconfirmed, setSellerUnconfirmed] = useState(false);
  const [sellerConflict, setSellerConflict] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submissionError, setSubmissionError] = useState<string | null>(null);
  const [conversation, setConversation] = useState<ConversationDetail | null>(null);
  const [messages, setMessages] = useState<ConversationMessage[]>([]);
  const [showTyping, setShowTyping] = useState(false);
  const [replyText, setReplyText] = useState('');
  const [replying, setReplying] = useState(false);
  const [replyError, setReplyError] = useState('');
  const [accepted, setAccepted] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const sending = useRef(false);
  const readVersion = useRef(0);
  const statusVersion = useRef(0);
  const owner = isAuthenticated ? authSessionIdentity(useAuthStore.getState()) : null;
  const visitRef = useRef({ owner, generation: authSessionOwner() });
  // Retire each visit synchronously, including batched account changes.
  const visitRetiredRef = useRef(false);
  const [renderedVisit, setRenderedVisit] = useState(visitRef.current);
  const [, notifyOwnerChange] = useState(0);
  const creating = useRef<AbortController | null>(null);
  if (visitRef.current.owner !== owner) {
    visitRetiredRef.current = true;
    visitRef.current = { owner, generation: authSessionOwner() };
  }
  const visit = visitRef.current;

  // Store notifications retire visits synchronously, including A -> B -> A
  // transitions batched before React renders. Token rotation keeps the owner.
  useLayoutEffect(() => {
    const retire = (nextOwner: string | null) => {
      visitRetiredRef.current = true;
      visitRef.current = { owner: nextOwner, generation: authSessionOwner() };
      notifyOwnerChange(version => version + 1);
    };
    const unsubscribe = useAuthStore.subscribe(state => {
      const nextOwner = state.isAuthenticated ? authSessionIdentity(state) : null;
      if (visitRef.current.owner !== nextOwner) retire(nextOwner);
    });
    const unsubscribeOwner = subscribeAuthSessionOwner(change => {
      if (visitRef.current.owner !== null || change === 'restore') retire(visitRef.current.owner);
    });
    return () => { unsubscribe(); unsubscribeOwner(); };
  }, []);

  if (renderedVisit !== visit) {
    setRenderedVisit(visit);
    setConversation(null);
    setMessages([]);
    setReplyText('');
    setReplyError('');
    setAccepted(null);
    setRefreshError('');
    setRefreshing(false);
    setReplying(false);
    setShowTyping(false);
    setSubmissionError(null);
    setQuestion('');
    setRestoredQuestion(null);
    blockedQuestions.current.clear();
    privateQuestions.current.clear();
    setSellerUnconfirmed(false);
    setSellerConflict(false);
    setSellerChoice(null);
    if (creating.current) {
      creating.current.abort();
      setSubmitting(false);
    }
    creating.current = null;
    sending.current = false;
    readVersion.current += 1;
  }
  const [anonymousMessages, setAnonymousMessages] = useState<AnonymousInquiryMessage[]>([]);
  const [anonymousError, setAnonymousError] = useState<'error' | 'timeout' | null>(null);
  const [anonymousAnswerStarted, setAnonymousAnswerStarted] = useState(false);
  const [anonymousWaitElapsed, setAnonymousWaitElapsed] = useState(false);
  const [anonymousSubmissionInProgress, setAnonymousSubmissionInProgress] = useState(false);
  const anonymousSessionRef = useRef<string | null>(null);
  const anonymousAbortRef = useRef<(AnonymousAttemptResource<AbortController> & { question: string }) | null>(null);
  const anonymousWaitTimerRef = useRef<AnonymousAttemptResource<ReturnType<typeof setTimeout>> | null>(null);
  const anonymousDeadlineTimerRef = useRef<AnonymousAttemptResource<ReturnType<typeof setTimeout>> | null>(null);
  const anonymousAttemptRef = useRef(0);
  const mountedRef = useRef(true);

  const clearAnonymousAttemptTimers = useCallback((attemptId?: number) => {
    if (
      anonymousWaitTimerRef.current !== null
      && (attemptId === undefined || anonymousWaitTimerRef.current.attemptId === attemptId)
    ) {
      clearTimeout(anonymousWaitTimerRef.current.value);
      anonymousWaitTimerRef.current = null;
    }

    if (
      anonymousDeadlineTimerRef.current !== null
      && (attemptId === undefined || anonymousDeadlineTimerRef.current.attemptId === attemptId)
    ) {
      clearTimeout(anonymousDeadlineTimerRef.current.value);
      anonymousDeadlineTimerRef.current = null;
    }
  }, []);

  useLayoutEffect(() => {
    if (isAuthenticated && visit.owner === null) return;
    const restored = takeListingSellerDraft({ listingId, destination: `/listings/${encodeURIComponent(listingSlug)}` });
    if (restored) {
      setRestoredQuestion(restored.question ?? null);
      if (restored.independentQuestion !== undefined) setQuestion(restored.independentQuestion);
    }
  }, [isAuthenticated, listingId, listingSlug, visit]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      creating.current?.abort();
      anonymousAttemptRef.current += 1;
      clearAnonymousAttemptTimers();
      anonymousAbortRef.current?.value.abort();
      anonymousAbortRef.current = null;
    };
  }, [clearAnonymousAttemptTimers]);

  // Stop asynchronous public work when the visit changes.
  useLayoutEffect(() => {
    if (!visitRetiredRef.current) return;
    visitRetiredRef.current = false;
    anonymousAttemptRef.current += 1;
    clearAnonymousAttemptTimers();
    anonymousAbortRef.current?.value.abort();
    anonymousAbortRef.current = null;
    setAnonymousSubmissionInProgress(false);
    setAnonymousWaitElapsed(false);
    setAnonymousError(null);
    anonymousSessionRef.current = null;
    setAnonymousMessages([]);
    setSubmitting(false);
  }, [renderedVisit, clearAnonymousAttemptTimers]);

  const current = useCallback(() => mountedRef.current
    && visitRef.current === visit
    && (visit.owner === null || authSessionOwner() === visit.generation)
    && (useAuthStore.getState().isAuthenticated ? authSessionIdentity(useAuthStore.getState()) : null) === visit.owner, [visit]);

  useLayoutEffect(() => registerListingWidgetDraft(() =>
    current() && question && !privateQuestions.current.has(question.trim())
      && anonymousAbortRef.current?.question !== question.trim()
      ? { scope: { listingId, destination: scope.destination }, question } : undefined
  ), [current, listingId, question, scope.destination]);

  function editQuestion(text: string) {
    draftRevision.current += 1;
    setQuestion(text);
    setSellerChoice(null);
  }
  useEvaluationQuestion(
    conversation ? replyField : questionField,
    conversation ? setReplyText : editQuestion,
    !conversation || (!replying && !accepted),
  );

  // Poll for new messages after submission
  const handleNewMessages = useCallback((newMsgs: ConversationMessage[], status: ConversationDetail['status']) => {
    if (!current()) return;
    statusVersion.current += 1;
    setMessages((prev) => mergeConversationMessages(prev, newMsgs));
    setConversation((prev) => prev ? { ...prev, status } : prev);
    setShowTyping(false);
  }, [current]);

  const { updateSince } = useConversationPoll(
    conversation?.id ?? null,
    conversation ? messages.at(-1)?.created_at ?? conversation.created_at : null,
    handleNewMessages,
    current
  );

  const askAllAI = async () => {
    if (!current() || creating.current || anonymousAbortRef.current || !question.trim()) return;

    setSubmissionError(null);
    setAnonymousError(null);
    setSellerChoice(null);

    const submittedQuestion = question;
    const revision = draftRevision.current;
    const attemptId = anonymousAttemptRef.current + 1;
    const questionMessageId = `anonymous-question-${attemptId}`;
    const answerMessageId = `anonymous-answer-${attemptId}`;
    const controller = new AbortController();
    let receivedAnswer = '';
    let receivedFallback = false;
    let privateReply = false;

    anonymousAttemptRef.current = attemptId;
    clearAnonymousAttemptTimers();
    anonymousAbortRef.current = { attemptId, value: controller, question: submittedQuestion.trim() };
    setSubmitting(true);
    setAnonymousSubmissionInProgress(true);
    setAnonymousAnswerStarted(false);
    setAnonymousWaitElapsed(false);
    const waitTimer = setTimeout(() => {
      if (anonymousWaitTimerRef.current?.attemptId === attemptId) {
        anonymousWaitTimerRef.current = null;
      }
      if (mountedRef.current && anonymousAttemptRef.current === attemptId) {
        setAnonymousWaitElapsed(true);
      }
    }, ANONYMOUS_WAIT_NOTICE_DELAY_MS);
    anonymousWaitTimerRef.current = { attemptId, value: waitTimer };

    const deadlineTimer = setTimeout(() => {
      if (!mountedRef.current || anonymousAttemptRef.current !== attemptId) return;

      if (anonymousDeadlineTimerRef.current?.attemptId === attemptId) {
        anonymousDeadlineTimerRef.current = null;
      }
      clearAnonymousAttemptTimers(attemptId);
      if (anonymousAbortRef.current?.attemptId === attemptId) {
        anonymousAbortRef.current.value.abort();
        anonymousAbortRef.current = null;
      }
      anonymousAttemptRef.current += 1;
      if (!receivedFallback) {
        setAnonymousMessages((prev) => prev.filter(
          (message) => message.id !== questionMessageId && message.id !== answerMessageId
        ));
        setAnonymousError('timeout');
      }
      setAnonymousWaitElapsed(false);
      setAnonymousAnswerStarted(false);
      setAnonymousSubmissionInProgress(false);
      setSubmitting(false);
    }, ANONYMOUS_ATTEMPT_DEADLINE_MS);
    anonymousDeadlineTimerRef.current = { attemptId, value: deadlineTimer };

    setAnonymousMessages((prev) => [
      ...prev,
      {
        id: questionMessageId,
        conversation_id: '',
        role: 'buyer',
        content: submittedQuestion,
        created_at: new Date().toISOString(),
      },
    ]);

    function showAnswer(content: string, safeOutcome?: AnonymousSafeOutcome) {
      receivedFallback = Boolean(safeOutcome);
      receivedAnswer = content;
      setAnonymousAnswerStarted(true);
      if (safeOutcome === 'message_too_long') {
        blockedQuestions.current.add(submittedQuestion.trim());
        setSellerChoice(selected => selected?.trim() === submittedQuestion.trim() ? null : selected);
      }
      const answer: AnonymousInquiryMessage = {
        id: answerMessageId,
        conversation_id: '',
        role: 'allai',
        content,
        safeOutcome,
        sellerQuestion: safeOutcome && !privateReply ? submittedQuestion : undefined,
        sellerDraftRevision: revision,
        created_at: new Date().toISOString(),
      };
      setAnonymousMessages(prev => prev.some(message => message.id === answerMessageId)
        ? prev.map(message => message.id === answerMessageId ? answer : message)
        : [...prev, answer]);
    }

    try {
      let sessionId = anonymousSessionRef.current;
      if (!sessionId) {
        const createdSessionId = await createAnonymousSession({ signal: controller.signal });
        if (!mountedRef.current || anonymousAttemptRef.current !== attemptId) return;
        anonymousSessionRef.current = createdSessionId;
        sessionId = createdSessionId;
      }
      if (!mountedRef.current || anonymousAttemptRef.current !== attemptId) return;

      const response = await sendAnonymousMessage({
        session_id: sessionId,
        message: `Question about the listing "${listingTitle}" (slug: ${listingSlug}):\n\n${submittedQuestion}`,
        context: {
          page: `/listings/${listingSlug}`,
          listing_id: listingId,
        },
        locale,
        stream: true,
      }, { signal: controller.signal });

      if (response.status === 404 && anonymousSessionRef.current === sessionId) {
        anonymousSessionRef.current = null;
      }
      if (!mountedRef.current || anonymousAttemptRef.current !== attemptId) return;
      if (!response.ok || !response.body) {
        const payload = await response.json().catch(() => null);
        const backendCode = payload?.detail?.error;
        const outcome = isAnonymousSafeOutcome(backendCode) ? backendCode
          : backendCode === 'surface_unavailable' || response.status === 403 ? 'surface_disabled'
          : response.status === 429 ? 'rate_limited'
          : response.status === 413 ? 'message_too_long' : backendCode;
        if (!mountedRef.current || anonymousAttemptRef.current !== attemptId) return;
        if (isAnonymousSafeOutcome(outcome)) {
          showAnswer(resources.safeOutcomes[outcome], outcome);
          return;
        }
        throw new Error('Anonymous message request failed');
      }

      let correctingAnswer = false;
      let requiresTerminal = false;
      let verifiedTerminal = false;
      await readAnonymousMessageStream(response.body, (event, name) => {
        if (!current() || anonymousAttemptRef.current !== attemptId) return;
        const type = name ?? event.type;
        if (isTicketStatusEvent(event, name)) {
          privateReply = true;
          privateQuestions.current.add(submittedQuestion.trim());
          setSellerChoice(selected => selected?.trim() === submittedQuestion.trim() ? null : selected);
          setAnonymousMessages(prev => prev.map(message => message.sellerQuestion?.trim() === submittedQuestion.trim()
            ? { ...message, sellerQuestion: undefined } : message));
          return;
        }
        if (receivedFallback) return;
        if ((type === 'safe_failure' || type === 'done') && isAnonymousSafeOutcome(event.outcome)) {
          showAnswer(resources.safeOutcomes[event.outcome], event.outcome);
          return;
        }
        if (event.error || type === 'error') {
          correctingAnswer = true;
          return;
        }
        if (correctingAnswer) return;
        if (type === 'done') {
          verifiedTerminal = event.outcome === 'answer';
          return;
        }
        if (type === 'answer') requiresTerminal = true;
        const delta = event.text ?? (type === 'delta' ? event.chunk : undefined);
        if (typeof delta !== 'string' || !delta) return;
        showAnswer(type === 'answer' ? delta : receivedAnswer + delta);
      }, ANONYMOUS_ATTEMPT_DEADLINE_MS + 1, controller.signal);

      if (!mountedRef.current || anonymousAttemptRef.current !== attemptId) return;
      if (receivedFallback) return;
      if (correctingAnswer || (requiresTerminal && !verifiedTerminal) || !receivedAnswer.trim()) {
        throw new Error('Listing answer unavailable');
      }
      blockedQuestions.current.delete(submittedQuestion.trim());
      setAnonymousMessages(prev => prev.map(message => message.id === answerMessageId
        ? { ...message, sellerQuestion: privateReply ? undefined : submittedQuestion } : message));
      if (draftRevision.current === revision) setQuestion('');
    } catch (error) {
      if (
        mountedRef.current
        && anonymousAttemptRef.current === attemptId
        && !(error instanceof Error && error.name === 'AbortError')
      ) {
        if (!receivedFallback) {
          setAnonymousError('error');
          setAnonymousMessages(prev => prev.filter(message => message.id !== questionMessageId && message.id !== answerMessageId));
        }
      }
    } finally {
      clearAnonymousAttemptTimers(attemptId);
      if (mountedRef.current && anonymousAttemptRef.current === attemptId) {
        setAnonymousWaitElapsed(false);
        setAnonymousSubmissionInProgress(false);
        setSubmitting(false);
      }
      if (anonymousAbortRef.current?.attemptId === attemptId) {
        anonymousAbortRef.current = null;
      }
    }
  };

  const sendSeller = async (exactQuestion: string, sourceRevision?: number) => {
    if (!current() || creating.current || anonymousAbortRef.current || !exactQuestion.trim()
      || sellerQuestionLengthIssue(exactQuestion) || privateQuestions.current.has(exactQuestion.trim())
      || sellerUnconfirmed || sellerConflict || blockedQuestions.current.has(exactQuestion.trim())) return;
    if (visit.owner === null) return;
    const controller = new AbortController();
    creating.current = controller;
    setSubmissionError(null);
    setSubmitting(true);
    try {
      const conv = await createInquiry(listingId, exactQuestion, true, controller.signal);
      if (!current()) return;
      setConversation(conv);
      setMessages(conv.messages);
      if (question === exactQuestion && draftRevision.current === sourceRevision) setQuestion('');
      if (restoredQuestion === exactQuestion) setRestoredQuestion(null);
      setShowTyping(true);
      // Set watermark for polling
      const lastMsg = conv.messages[conv.messages.length - 1];
      if (lastMsg) updateSince(lastMsg.created_at);
    } catch (err) {
      if (!current()) return;
      const failure = sellerQuestionFailure(err, recovery);
      if (failure.kind === 'conflict') setSellerConflict(true);
      else if (failure.kind === 'unconfirmed') setSellerUnconfirmed(true);
      else setSubmissionError(failure.message || recovery.sellerSendFailed);
    } finally {
      if (current()) {
        creating.current = null;
        setSubmitting(false);
      }
    }
  };

  const refresh = async () => {
    if (!current() || !conversation) return;
    const version = ++readVersion.current;
    const statusAtStart = statusVersion.current;
    setRefreshing(true);
    try {
      const data = await getConversation(conversation.id);
      if (!current() || version !== readVersion.current) return;
      setConversation((prev) => statusAtStart === statusVersion.current || !prev
        ? data : { ...data, status: prev.status });
      setMessages((prev) => mergeConversationMessages(prev, data.messages ?? []));
      const latest = (data.messages ?? []).at(-1)?.created_at;
      if (latest) updateSince(latest);
      setRefreshError('');
      setShowTyping(false);
    } catch {
      if (current() && version === readVersion.current) setRefreshError(customerActionError("refresh your conversation"));
    } finally {
      if (current() && version === readVersion.current) setRefreshing(false);
    }
  };

  useEffect(() => {
    if (accepted && messages.some((message) => message.id === accepted)) {
      setAccepted(null);
      setRefreshError('');
    }
  }, [accepted, messages]);

  const handleReply = async () => {
    if (!current() || sending.current || accepted || !replyText.trim() || !conversation) return;
    sending.current = true;
    setReplying(true);
    setReplyError('');
    let ack;
    try {
      ack = await replyToConversation(conversation.id, replyText.trim(), 'buyer');
      if (!ack.success) throw new Error('Reply not accepted');
    } catch (err) {
      if (current()) {

        setReplyError(customerRefusal(err, INQUIRY_REFUSALS, customerActionError("send your reply")));
        sending.current = false;
        setReplying(false);
      }
      return;
    }
    if (!current()) return;
    setAccepted(ack.message_id);
    setReplyText('');
    await refresh();
    if (current()) {
      sending.current = false;
      setReplying(false);
    }
  };

  const escalatedStatus = conversation?.status === 'escalated' || conversation?.status === 'awaiting_seller';
  const showAnonymousWaitNotice = anonymousSubmissionInProgress && anonymousWaitElapsed;
  const publicInformationLinks = <PublicListingLinks copy={recovery} {...{ schemaHref, documentationHref, sampleHref }} />;

  function sellerButton(exactQuestion: string, sourceRevision?: number) {
    if (privateQuestions.current.has(exactQuestion.trim())) return null;
    const tooLong = blockedQuestions.current.has(exactQuestion.trim());
    const lengthIssue = sellerQuestionLengthIssue(exactQuestion);
    if (lengthIssue) return <p className="mt-2 text-sm">{recovery[lengthIssue]}</p>;
    return <>{tooLong && <p className="mt-2 text-sm">{recovery.sellerTooLong}</p>}
      <SellerQuestionButton copy={recovery} signedIn={isAuthenticated}
      disabled={!exactQuestion.trim() || tooLong || anonymousSubmissionInProgress || (isAuthenticated && submitting) || sellerUnconfirmed || sellerConflict}
      onClick={() => {
        if (!current() || anonymousAbortRef.current || privateQuestions.current.has(exactQuestion.trim())) return;
        if (isAuthenticated) void sendSeller(exactQuestion, sourceRevision);
        else setSellerChoice(exactQuestion);
      }} /></>;
  }

  // Show conversation thread if already submitted
  if (conversation) {
    return (
      <div className="rounded-xl border border-gray-200 p-6">
        <h3 id="ask-a-question" tabIndex={-1} className="scroll-mt-24 font-semibold text-gray-900 mb-4">
          {recovery.inquiryTitle}
        </h3>
        <div className="max-h-80 overflow-y-auto mb-4">
          <ConversationThread
            messages={messages}
            viewerRole="buyer"
            showTypingIndicator={showTyping}
          />
        </div>

        {escalatedStatus && (
          <div className="rounded-lg bg-yellow-50 border border-yellow-200 px-3 py-2 mb-3">
            <p className="text-sm text-yellow-800">
              Your question was passed to the seller. We&apos;ll notify you when they reply.
            </p>
            {publicInformationLinks}
          </div>
        )}

        {accepted && <p role="status">Reply accepted. Waiting to refresh the server thread.</p>}
        {refreshError && <p role="alert">{refreshError}</p>}
        {(accepted || refreshError) && <button onClick={() => void refresh()} disabled={refreshing}>Refresh conversation</button>}
        {replyError && <p role="alert">{replyError}</p>}
        <div className="flex gap-2">
          <input
            ref={replyField}
            type="text"
            disabled={replying || !!accepted}
            value={replyText}
            onChange={(e) => setReplyText(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
              if (e.key === 'Enter' && !e.shiftKey) void handleReply();
            }}
            placeholder="Follow up..."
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

        {question && <div className="mt-3 rounded-lg border border-gray-200 p-3 text-sm">
          <label className="block">
            {recovery.unsentQuestion}
            <textarea ref={questionField} value={question} autoComplete="off" className="block w-full scroll-mt-32 rounded border p-2"
              onChange={event => editQuestion(event.target.value)} />
          </label>
          <button type="button" className="min-h-11 underline" onClick={() => setQuestion('')}>{recovery.cancel}</button>
        </div>}
        <div className="mt-3">
          <Link
            href={`/dashboard/inquiries/${conversation.id}`}
            className="text-sm text-[#3F51B5] hover:underline"
          >
            {recovery.viewInquiry}
          </Link>
        </div>
      </div>
    );
  }

  // Initial question form
  return (
    <div className="rounded-xl border border-gray-200 p-6">
      <h3 id="ask-a-question" tabIndex={-1} className="scroll-mt-24 font-semibold text-gray-900 mb-3">Ask a Question</h3>
      {initialQuestion && <p role="status" className="mb-3 text-sm text-gray-700">{recovery.qaUnavailableWithText}</p>}
      <p id="listing-question-guidance" className="text-sm text-gray-500 mb-4">
        {recovery.sellerGuidance}
      </p>
      {anonymousMessages.length > 0 && (
        <div className="max-h-80 overflow-y-auto mb-4" aria-live="polite">
          <ConversationThread
            messages={anonymousMessages}
            viewerRole="buyer"
            showTypingIndicator={submitting && !anonymousAnswerStarted}
            renderContent={(message) => {
              if (message.role !== 'allai') return;
              return <>
                {isListingSellerFallback(message.safeOutcome) ? <>
                  {message.safeOutcome === 'retrieval_unavailable' ? recovery.retrievalUnavailable : recovery.noAnswer}
                  {publicInformationLinks}
                </> : message.safeOutcome ? resources.safeOutcomes[message.safeOutcome]
                  : <AllAIMarkdown theme="light">{message.content}</AllAIMarkdown>}
                {message.sellerQuestion !== undefined && sellerButton(message.sellerQuestion, message.sellerDraftRevision)}
              </>;
            }}
          />
        </div>
      )}
      <textarea
        ref={questionField}
        aria-label="Your question"
        aria-describedby="listing-question-guidance"
        value={question}
        autoComplete="off"
        onChange={event => editQuestion(event.target.value)}
        placeholder="What would you like to know about this dataset?"
        rows={3}
        className="w-full scroll-mt-32 rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5] focus:border-transparent resize-none"
      />
      <button
        onClick={() => void askAllAI()}
        disabled={submitting || !question.trim()}
        className="mt-3 w-full rounded-lg bg-[#3F51B5] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#3545a0] disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center"
      >
        {submitting ? (
          <>
            <svg className="animate-spin -ml-1 mr-2 h-4 w-4 text-white" fill="none" viewBox="0 0 24 24">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
            </svg>
            {anonymousSubmissionInProgress
              ? (showAnonymousWaitNotice ? 'Still working...' : 'Checking public information...')
              : 'Submitting...'}
          </>
        ) : (
          'Ask allAI'
        )}
      </button>
      {(!isAuthenticated || anonymousSubmissionInProgress) && (
        <p
          className={showAnonymousWaitNotice
            ? 'text-xs text-gray-600 mt-2 text-center'
            : 'sr-only'}
          role="status"
        >
          {showAnonymousWaitNotice && (
            <>allAI is checking current public information. You may keep waiting.</>
          )}
        </p>
      )}
      {isAuthenticated && submissionError && (
        <div className="text-sm text-gray-700 mt-2" role="alert">
          <p>{submissionError === INQUIRY_UNAVAILABLE ? <>This listing isn&apos;t available for questions right now. <Link href="/find-data" className="underline">Browse similar data.</Link></> : submissionError}</p>
          {publicInformationLinks}
        </div>
      )}
      {anonymousError && (
        <div className="rounded-lg bg-gray-50 p-3 text-sm text-gray-700 mt-3" role="alert">
          <p>{anonymousError === 'timeout' ? recovery.timeout : recovery.retrievalUnavailable}</p>
          {publicInformationLinks}
        </div>
      )}
      {question.trim() && !anonymousMessages.some(message => message.sellerQuestion === question) && sellerButton(question, draftRevision.current)}
      {restoredQuestion !== null && (
        <div className="mt-3 rounded-lg border border-gray-200 p-3 text-sm">
          <p className="font-medium">{recovery.sellerDraft}</p>
          <p className="whitespace-pre-wrap break-words">{restoredQuestion}</p>
          {sellerButton(restoredQuestion)}
          <button type="button" className="ml-3 min-h-11 underline" onClick={() => setRestoredQuestion(null)}>{recovery.cancel}</button>
        </div>
      )}
      {!isAuthenticated && sellerChoice !== null && (
        <SellerQuestionChoice scope={scope} question={sellerChoice}
          independentQuestion={question === sellerChoice || privateQuestions.current.has(question.trim()) ? undefined : question}
          copy={recovery} onCancel={() => setSellerChoice(null)}
          current={() => current() && !anonymousAbortRef.current && !blockedQuestions.current.has(sellerChoice.trim())
            && !privateQuestions.current.has(sellerChoice.trim())} />
      )}
      {sellerConflict && <p role="alert">{recovery.sellerAlreadyExists}{' '}
        <Link href="/dashboard/inquiries" className="underline">{recovery.viewInquiries}</Link>
      </p>}
      {sellerUnconfirmed && <p role="status">{recovery.sellerUnconfirmed}{' '}
        <Link href="/dashboard/inquiries" className="underline">{recovery.viewInquiries}</Link>
      </p>}
    </div>
  );
}
