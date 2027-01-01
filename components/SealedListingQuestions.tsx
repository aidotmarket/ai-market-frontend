'use client';

import { useContext, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import Link from 'next/link';
import { createInquiry } from '@/api/conversations';
import { registerListingWidgetDraft, takeListingSellerDraft } from '@/lib/continuity/listing-seller-draft';
import { ListingDetailsLink, PublicListingLinks, SellerQuestionButton, SellerQuestionChoice, sellerQuestionFailure, sellerQuestionLengthIssue, type ListingInformationLinks, type ListingQuestionResources } from '@/components/ListingSellerQuestion';
import { isTicketStatusEvent, readAnonymousMessageStream } from '@/api/anonymousChat';
import { useEvaluationQuestion } from '@/components/listings/BuyerListingDisplay';
import { useAllAILocale } from '@/components/allai/AllAIContext';
import AllAIMarkdown from '@/components/allai/AllAIMarkdown';
import { authSessionOwner, isAuthSessionOwner, subscribeAuthSessionOwner } from '@/lib/auth-session-owner';
import { MAX_CHECKPOINT_BYTES } from '@/lib/continuity/checkpoint';
import { isListingQuestionProtected, ListingConflictText, openListingCheckpoint, selectedListingQuestion, type ListingAdmission } from '@/lib/continuity/listing';
import { ListingAdmissionInput, ListingAdmissionResourceOwner } from '@/lib/continuity/listing-admission';
import type { ListingReturnEntry } from '@/lib/continuity/listing-admission-http';
import { LISTING_TURN_TIMEOUT_MS } from '@/lib/continuity/listing-admission-http';
import type { Action, Snapshot } from '@/lib/continuity/state';
import { anonymousAllAIResources, isAnonymousSafeOutcome, isListingSellerFallback, type AnonymousAllAILocale, type AnonymousSafeOutcome } from '@/lib/i18n/anonymous-allai';
import { authSessionIdentity, useAuthStore } from '@/store/auth';

type ListingSnapshot = Snapshot<'listing'>;
type TerminalAction = Extract<Action, { type: 'finish-turn' | 'interrupt-turn' }>;
type View = {
  snapshot: ListingSnapshot | null;
  draft?: string;
  writeFailed?: boolean;
  unsavedTurn?: boolean;
  sellerChoice?: string;
  restoredQuestion?: string;
  sellerPending?: boolean;
  sellerUnconfirmed?: boolean;
  expired?: boolean;
  sellerConflict?: boolean;
  sellerError?: string;
  inquiryId?: string;
  signInNotStarted?: boolean;
  /** Display only: why the server refused this interrupted turn. Never saved. */
  turnNotice?: { ordinal: number; conflict: 'pending' | 'busy' };
};

/** The unsent draft shown after the private Q&A ended, held only for the bounded sample time. */
type ExpiredDraftHold = {
  admission: ListingAdmission;
  text: string;
  /** Fresh, side-effect-free check: never re-reads the checkpoint, re-arms a timer or extends the hold. */
  current: () => boolean;
  withdraw: () => void;
};

function sellerQuestionTooLong(snapshot: ListingSnapshot | null, question: string) {
  return snapshot?.turns.some(turn => turn.question.trim() === question.trim()
    && turn.result.kind === 'fallback' && turn.result.outcome === 'message_too_long') ?? false;
}

function listingVisit(admission: ListingAdmission) {
  const { flowId, visitId, generation } = admission.options.scope;
  return { flowId, visitId, generation };
}

const MAX_MANAGED_STREAM_BYTES = 256 * 1024;

async function readManagedTurn(body: ReadableStream<Uint8Array>, signal: AbortSignal,
  locale: AnonymousAllAILocale, isCurrent: () => boolean) {
  let release: { kind: 'answered'; answer: string } | { kind: 'fallback'; outcome: AnonymousSafeOutcome } | undefined;
  let progress = false;
  let usage = false;
  let done = false;
  await readAnonymousMessageStream(body, (event, name) => {
    if (!done && !isTicketStatusEvent(event, name) && !Object.hasOwn(event, 'error')
      && (event.type === undefined || event.type === name)) {
      if (name === 'progress' && event.type === name && !progress && !release && event.stage === 'working') {
        progress = true;
        return;
      }
      if (name === 'answer' && event.type === name && !release && event.outcome === 'answer' && event.locale === locale
        && typeof event.text === 'string' && event.text.trim()) {
        release = { kind: 'answered', answer: event.text };
        return;
      }
      if (name === 'safe_failure' && event.type === name && !release && isAnonymousSafeOutcome(event.outcome) && event.locale === locale
        && typeof event.text === 'string' && event.text.trim()) {
        release = { kind: 'fallback', outcome: event.outcome };
        return;
      }
      if (name === 'usage' && release && !usage && event.token_usage && typeof event.token_usage === 'object'
        && !Array.isArray(event.token_usage)) {
        usage = true;
        return;
      }
      if (name === 'done' && release && event.outcome === (release.kind === 'answered' ? 'answer' : release.outcome)) {
        done = true;
        return;
      }
    }
    throw new Error('Invalid listing question event');
  }, LISTING_TURN_TIMEOUT_MS, signal, { maxBytes: MAX_MANAGED_STREAM_BYTES, isCurrent });
  if (done) return release;
}

function subscribeVisibility(listener: () => void) {
  document.addEventListener('visibilitychange', listener);
  return () => document.removeEventListener('visibilitychange', listener);
}

const isVisible = () => document.visibilityState === 'visible';
const serverVisibility = () => false;

const subscribeNothing = () => () => {};

export default function SealedListingQuestions({ admission, listingId, listingSlug, ordinary, ...links }: ListingInformationLinks & {
  admission: ListingAdmission | null;
  ordinary?: (initialQuestion?: string) => ReactNode;
  listingId: string;
  listingSlug: string;
}) {
  const { hydrated, isAuthenticated, user } = useAuthStore();
  const visible = useSyncExternalStore(subscribeVisibility, isVisible, serverVisibility);
  const accountId = isAuthenticated ? user?.id : null;
  const owner = useSyncExternalStore(subscribeAuthSessionOwner, authSessionOwner, authSessionOwner);
  const locale = useAllAILocale();
  const resources = anonymousAllAIResources(locale);
  const copy = resources.listingRecovery;
  const destination = `/listings/${encodeURIComponent(listingSlug)}`;
  const admissionInput = useContext(ListingAdmissionInput);
  const bindResource = useContext(ListingAdmissionResourceOwner);
  const observeResource = admissionInput?.observeResource;
  const resource = { listingId, destination };
  const initialEditable = visible && admissionInput?.canEdit(resource);
  const entry = visible ? admissionInput?.entry : undefined;
  const initialInput = entry?.listingId === listingId && entry.destination === destination ? entry : undefined;
  const hold = visible ? admissionInput?.returnHold : undefined;
  const returnHold = hold?.listingId === listingId && hold.destination === destination ? hold : undefined;
  const [view, setView] = useState<View>({ snapshot: null });
  const conflictSource = admission?.writerConflict;
  const writerConflict = useSyncExternalStore(
    conflictSource?.subscribe ?? subscribeNothing,
    () => conflictSource?.current() ?? false,
    () => false,
  );
  const held = useContext(ListingConflictText);
  const questionField = useRef<HTMLTextAreaElement>(null);
  const [copied, setCopied] = useState<{ text: string; result: 'copied' | 'selected' }>();
  const expiredHold = useRef<ExpiredDraftHold>(null);
  const deliveredAdmission = useRef(admission);
  // Entry text withdrawn by a failed copy check stays hidden here even before the provider's republication renders.
  const [withdrawnEntry, setWithdrawnEntry] = useState<{ entry: object; question: string }>();
  const returnedDraft = useRef<{ admission: ListingAdmission; question: string }>(null);
  const suspendedAdmissions = useRef(new WeakSet<ListingAdmission>());
  const controls = useRef<{
    admission: ListingAdmission;
    accept: (action: Action) => ListingSnapshot | null;
    ask: (locale: AnonymousAllAILocale) => void;
    retry: (interrupt: boolean) => void;
    chooseSeller: (question?: string, ordinal?: number) => void;
    prepareReturn: (entry: 'login' | 'register') => boolean;
    navigateReturn: (entry: ListingReturnEntry) => boolean;
    discardRestored: () => void;
    canStageSeller: (question: string) => boolean;
    sendSeller: (copy: ListingQuestionResources, expectedText: string, ordinal?: number) => void;
    /** Re-checks the admission this view shows; a lost authority withdraws the view. */
    stillCurrent: () => boolean;
  }>(null);

  useLayoutEffect(() => {
    if (bindResource) return;
    observeResource?.({ listingId, destination });
  }, [bindResource, observeResource, listingId, destination]);

  useLayoutEffect(() => bindResource?.({ listingId, destination }), [bindResource, listingId, destination]);

  useLayoutEffect(() => {
    deliveredAdmission.current = admission;
  }, [admission]);

  useLayoutEffect(() => {
    const qualified = Boolean(admission?.qualifiedClock && !admission.recovery);
    const bindingIsCurrent = () => {
      const auth = useAuthStore.getState();
      return auth.hydrated && isAuthSessionOwner(owner) && auth.isAuthenticated === isAuthenticated
        && authSessionIdentity(auth) === accountId && (!qualified || window.location.pathname === destination);
    };
    if (!admission || suspendedAdmissions.current.has(admission) || !hydrated
      || accountId === undefined || admission.authOwner !== owner
      || admission.options.scope.resourceId !== listingId || admission.options.scope.destination !== destination) {
      returnedDraft.current = null;
      setView({ snapshot: null });
      return;
    }

    const opened = openListingCheckpoint(admission, accountId, bindingIsCurrent);
    if (!opened) {
      returnedDraft.current = null;
      setView({ snapshot: null });
      return;
    }
    const { checkpoint } = opened;
    const openedAdmission = admission;
    const detachReader = qualified ? admission.attachLiveReader?.() : undefined;
    const scope = { listingId, destination, ...listingVisit(admission) };
    const { streamQuestion, managedStream, recovery, anonymousReturn } = admission;
    const suspendAdmission = () => {
      suspendedAdmissions.current.add(admission);
      returnedDraft.current = null;
    };
    const now = admission.options.now ?? Date.now;
    let active = true;
    let expiryTimer: ReturnType<typeof setTimeout>;
    let scheduledDeadline: number | undefined;
    let snapshot: ListingSnapshot | null = opened.snapshot;
    let waitingForClock = false;
    let abort: (() => void) | undefined;
    let unsaved: TerminalAction | undefined;
    let writeFailed = false;
    const returnedSelection = accountId === null ? anonymousReturn?.selection() : undefined;
    let sellerChoice = returnedSelection?.revision === opened.snapshot.revision
      ? selectedListingQuestion(opened.snapshot, returnedSelection.selection) : undefined;
    let sellerOrdinal = sellerChoice && returnedSelection?.selection.kind === 'turn' ? returnedSelection.selection.ordinal : undefined;
    const restored = !recovery && !admission.requirePreparedReturn && returnedDraft.current?.admission !== admission
      ? takeListingSellerDraft(scope) : undefined;
    if (returnedDraft.current?.admission !== admission) {
      returnedDraft.current = restored?.question !== undefined ? { admission, question: restored.question } : null;
    }
    let restoredQuestion = recovery && !recovery.dismissed()
      ? selectedListingQuestion(opened.snapshot, recovery.selection)
      : returnedDraft.current?.question;
    let sellerRequest: AbortController | undefined;
    let sellerUnconfirmed = false;
    let sellerConflict = false;
    let sellerError: string | undefined;
    let inquiryId: string | undefined;
    let acknowledgedDraft: { question: string; revision: number } | undefined;
    // A refused or exhausted sign-in departure brought the customer back here with the same choice offered.
    let signInNotStarted = Boolean(accountId === null && sellerChoice !== undefined && anonymousReturn?.notStarted?.());
    let heldDraft: ExpiredDraftHold | undefined;
    let turnNotice: View['turnNotice'];

    function publish() {
      setView({ snapshot, writeFailed, unsavedTurn: Boolean(unsaved), sellerChoice,
        restoredQuestion, sellerPending: Boolean(sellerRequest), sellerUnconfirmed, sellerConflict, sellerError, inquiryId,
        signInNotStarted: signInNotStarted && sellerChoice !== undefined, turnNotice });
    }

    /** The customer edited or tried again: the sign-in notice no longer describes the current state. */
    function clearSignInNotice() {
      if (!signInNotStarted) return false;
      signInNotStarted = false;
      anonymousReturn?.clearNotice?.();
      return true;
    }

    function dropHeldDraft() {
      if (heldDraft && expiredHold.current === heldDraft) expiredHold.current = null;
      heldDraft = undefined;
    }

    function abortPending() {
      abort?.();
      const request = sellerRequest;
      if (request) {
        sellerUnconfirmed = true;
        sellerRequest = undefined;
        request.abort();
      }
    }

    function release() {
      active = false;
      dropHeldDraft();
      controls.current = null;
      snapshot = null;
      sellerChoice = undefined;
      restoredQuestion = undefined;
      unsaved = undefined;
      abortPending();
      clearTimeout(expiryTimer);
      checkpoint.release();
      detachReader?.();
    }

    function suspend() {
      if (!active) return;
      suspendAdmission();
      release();
      setView({ snapshot: null });
    }

    function revalidate(readback?: ReturnType<typeof checkpoint.read>) {
      if (!active) return false;
      const result = readback ?? checkpoint.read();
      const sameBinding = bindingIsCurrent();
      const hidden = qualified && !isVisible();
      if (result.status === 'active' && sameBinding && !hidden) {
        if (waitingForClock && result.snapshot.kind === 'listing') {
          waitingForClock = false;
          if (snapshot === null) {
            snapshot = result.snapshot;
            recoverPending();
            publish();
          }
        }
        scheduleExpiry();
        return true;
      }
      if (qualified && sameBinding && ((result.status === 'unavailable' && result.clockUnavailable)
        || (result.status === 'active' && hidden))) {
        waitingForClock = true;
        snapshot = null;
        sellerChoice = undefined;
        restoredQuestion = undefined;
        unsaved = undefined;
        abortPending();
        setView({ snapshot: null });
        scheduleExpiry(true);
      } else if (qualified && sameBinding && result.status === 'expired') {
        suspendAdmission();
        controls.current = null;
        snapshot = null;
        sellerChoice = undefined;
        restoredQuestion = undefined;
        unsaved = undefined;
        abortPending();
        clearTimeout(expiryTimer);
        const question = result.unsentDraft && 'question' in result.unsentDraft ? result.unsentDraft.question : undefined;
        const matchingAcknowledgement = acknowledgedDraft && acknowledgedDraft.question === question
          && acknowledgedDraft.revision === result.draftRevision;
        const remaining = question && !matchingAcknowledgement ? (admission?.qualifiedSampleRemaining?.() ?? 0) : 0;
        const draft = remaining > 0 ? question : undefined;
        dropHeldDraft();
        setView({ snapshot: null, expired: true, draft, sellerUnconfirmed });
        if (draft) {
          const withdrawDraft = () => {
            release();
            setView({ snapshot: null, expired: true, sellerUnconfirmed });
          };
          const heldUntil = performance.now() + remaining;
          const hold: ExpiredDraftHold = {
            admission: openedAdmission,
            text: draft,
            current: () => active && heldDraft === hold && expiredHold.current === hold
              && deliveredAdmission.current === openedAdmission
              && isVisible() && bindingIsCurrent() && performance.now() < heldUntil,
            withdraw: () => { if (heldDraft === hold) withdrawDraft(); },
          };
          heldDraft = hold;
          expiredHold.current = hold;
          expiryTimer = setTimeout(withdrawDraft, remaining);
        }
      } else {
        suspend();
      }
      return false;
    }

    function scheduleExpiry(uncertain = false) {
      const deadline = checkpoint.deadline();
      if (scheduledDeadline === deadline && !uncertain) return;
      clearTimeout(expiryTimer);
      scheduledDeadline = deadline;
      expiryTimer = setTimeout(() => {
        scheduledDeadline = undefined;
        revalidate();
      }, uncertain ? 25 : (qualified ? admission?.qualifiedUpperCutoffDelay?.(deadline) : undefined)
        ?? Math.max(0, deadline - now()));
    }

    function adopt(next: ListingSnapshot, action: Action) {
      snapshot = next;
      recovery?.acceptRevision(next.revision);
      if (recovery && restoredQuestion !== undefined) restoredQuestion = selectedListingQuestion(next, recovery.selection);
      if (action.type === 'edit-question') sellerChoice = undefined;
      if (action.type === 'edit-question' || action.type === 'recover-question' || action.type === 'begin-turn') clearSignInNotice();
      writeFailed = false;
      publish();
      return next;
    }

    function recoverPending() {
      const turn = snapshot?.turns.at(-1);
      if (!abort && turn?.result.kind === 'pending') {
        unsaved = { type: 'interrupt-turn', ordinal: turn.ordinal, privateReply: turn.privateReply };
      }
    }

    function accept(action: Action) {
      if (!active || !bindingIsCurrent() || (qualified && !isVisible())) return null;
      if (waitingForClock) {
        revalidate();
        return null;
      }
      const result = checkpoint.accept(action);
      scheduleExpiry();
      if (result.status === 'accepted' && result.snapshot.kind === 'listing') {
        return adopt(result.snapshot, action);
      }
      if (result.status !== 'accepted' && result.committed) {
        const readback = checkpoint.read();
        if (readback.status === 'active' && readback.snapshot.kind === 'listing' && bindingIsCurrent()) {
          const next = adopt(readback.snapshot, action);
          if (action.type !== 'begin-turn') return next;
          const turn = next.turns.at(-1);
          if (turn?.result.kind === 'pending') saveTerminal({ type: 'interrupt-turn', ordinal: turn.ordinal, privateReply: turn.privateReply });
          return null;
        }
        revalidate(readback);
        return null;
      }
      if (result.status === 'storage-failed' || result.status === 'capacity' || result.status === 'invalid-transition') {
        writeFailed = true;
        publish();
      } else {
        revalidate();
      }
      return null;
    }

    function saveTerminal(action: TerminalAction) {
      unsaved = undefined;
      if (!accept(action) && snapshot) {
        unsaved = action;
        publish();
      }
    }

    async function ask(questionLocale: AnonymousAllAILocale) {
      const wasWaiting = waitingForClock;
      if (abort || unsaved || !revalidate() || wasWaiting) return;
      turnNotice = undefined;
      // A restored pending turn must stay ineligible if the stream or its
      // terminal checkpoint write was interrupted before privacy was known.
      const begun = accept({ type: 'begin-turn', protectUntilTerminal: true });
      const turn = begun?.turns.at(-1);
      if (!turn) return;
      const { ordinal } = turn;
      const controller = new AbortController();
      let answer = '';
      let oversized = false;
      let receivedAnswer = false;
      let correctingAnswer = false;
      let privateReply = managedStream;
      let result: Extract<TerminalAction, { type: 'finish-turn' }>['result'] | undefined;
      let timer: ReturnType<typeof setTimeout>;
      const stop = () => {
        clearTimeout(timer);
        // Aborting can report a buffered privacy marker synchronously.
        controller.abort();
        abort = undefined;
      };
      const current = () => active && abort === stop && bindingIsCurrent();
      const complete = () => {
        if (!current()) return;
        stop();
        const terminal = result ?? (correctingAnswer ? { kind: 'failed' } as const : undefined);
        saveTerminal(terminal ? { type: 'finish-turn', ordinal, result: terminal, privateReply } : { type: 'interrupt-turn', ordinal, privateReply });
      };
      abort = stop;
      timer = setTimeout(() => complete(), LISTING_TURN_TIMEOUT_MS);
      let reading = false;
      try {
        const response = await streamQuestion(turn.question.trim(), questionLocale, controller.signal);
        if (!current()) {
          if ('body' in response) void response.body.cancel().catch(() => undefined);
          return;
        }
        if ('interrupted' in response) {
          privateReply = true;
          if (response.turnConflict) turnNotice = { ordinal, conflict: response.turnConflict };
          complete();
          return;
        }
        if ('outcome' in response) {
          result = isAnonymousSafeOutcome(response.outcome) ? { kind: 'fallback', outcome: response.outcome } : { kind: 'failed' };
          if (result.kind === 'fallback') privateReply = undefined;
          complete();
          return;
        }
        reading = true;
        if (response.managedSignal) {
          privateReply = true;
          result = await readManagedTurn(response.body, response.managedSignal, questionLocale,
            () => current() && isVisible() && revalidate());
          if (result) privateReply = undefined;
          complete();
          return;
        }
        await readAnonymousMessageStream(response.body, (event, name) => {
          if (!current()) return;
          const type = name ?? event.type;
          if (isTicketStatusEvent(event, name)) {
            if (!privateReply) {
              privateReply = true;
              if (sellerChoice?.trim() === turn.question.trim()) sellerChoice = undefined;
            }
            return;
          }
          if (controller.signal.aborted) return;
          if (correctingAnswer) {
            if (type === 'done') {
              result = event.outcome === 'answer_unverified'
                ? { kind: 'fallback', outcome: event.outcome } : { kind: 'failed' };
            }
          } else if ((type === 'safe_failure' || type === 'done') && isAnonymousSafeOutcome(event.outcome)) {
            if (result?.kind !== 'fallback' || result.outcome !== 'answer_unverified') {
              result = { kind: 'fallback', outcome: event.outcome };
            }
          } else if (result) {
            return;
          } else if (event.error || type === 'error') {
            // The feedback error can follow a provisional answer. Only the
            // final done event carries the typed correction.
            if (receivedAnswer) {
              answer = '';
              correctingAnswer = true;
            } else {
              result = { kind: 'failed' };
            }
          } else if (type === 'done') {
            result = event.outcome === 'answer' && answer.trim() && !oversized
              ? { kind: 'answered', answer } : { kind: 'failed' };
          } else if (type === 'answer' || type === 'delta') {
            const text = event.text ?? event.chunk;
            if (typeof text !== 'string') return;
            if (type === 'answer') receivedAnswer = true;
            const next = type === 'answer' ? text : answer + text;
            oversized = (type === 'delta' && oversized) || next.length > MAX_CHECKPOINT_BYTES;
            answer = oversized ? '' : next;
          }
        }, LISTING_TURN_TIMEOUT_MS + 1, controller.signal);
        complete();
      } catch {
        if (!reading && !managedStream) result = { kind: 'failed' };
        complete();
      }
    }

    function canSelectSellerQuestion(text: string, ordinal?: number) {
      if (!sellerEligible(text)) return false;
      if (ordinal === undefined) return text === restoredQuestion || text === snapshot?.draft.question;
      return snapshot?.turns.some(turn => turn.ordinal === ordinal && turn.question === text && turn.result.kind !== 'pending');
    }

    function sellerEligible(text: string) {
      return Boolean(text.trim()) && !sellerQuestionLengthIssue(text) && !abort && !unsaved
        && !isListingQuestionProtected(snapshot, text) && !sellerQuestionTooLong(snapshot, text);
    }

    async function sendSeller(copy: ListingQuestionResources, exactQuestion: string, ordinal?: number) {
      if (recovery || !revalidate() || !isAuthenticated || !accountId || sellerRequest || sellerUnconfirmed || sellerConflict || inquiryId
        || !canSelectSellerQuestion(exactQuestion, ordinal)) return;
      const sourceRevision = snapshot?.draft.question === exactQuestion ? snapshot.draftRevision : undefined;
      const controller = new AbortController();
      sellerRequest = controller;
      sellerError = undefined;
      publish();
      try {
        const inquiry = await createInquiry(listingId, exactQuestion, true, controller.signal);
        if (sellerRequest !== controller || controller.signal.aborted) return;
        if (sourceRevision !== undefined) acknowledgedDraft = { question: exactQuestion, revision: sourceRevision };
        sellerRequest = undefined;
        if (!revalidate()) return;
        inquiryId = inquiry.id;
        if (restoredQuestion === exactQuestion) {
          restoredQuestion = undefined;
          returnedDraft.current = null;
        }
        if (sourceRevision !== undefined && snapshot?.draft.question === exactQuestion && snapshot.draftRevision === sourceRevision) {
          accept({ type: 'edit-question', question: '' });
        }
        if (active && snapshot) publish();
      } catch (error) {
        if (sellerRequest !== controller || !revalidate()) return;
        const failure = sellerQuestionFailure(error, copy);
        if (failure.kind === 'unconfirmed') sellerUnconfirmed = true;
        else if (failure.kind === 'conflict') sellerConflict = true;
        else sellerError = failure.message;
      } finally {
        if (active && snapshot && sellerRequest === controller) {
          sellerRequest = undefined;
          publish();
        }
      }
    }

    function returnIntent() {
      if (!revalidate() || !snapshot || !sellerChoice || !sellerEligible(sellerChoice)) return;
      const selection = sellerOrdinal === undefined
        ? { kind: 'draft', draftRevision: snapshot.draftRevision } as const
        : { kind: 'turn', ordinal: sellerOrdinal } as const;
      if (selectedListingQuestion(snapshot, selection) === sellerChoice) {
        return { scope: admission!.options.scope, revision: snapshot.revision, selection };
      }
    }

    controls.current = {
      admission,
      accept,
      canStageSeller: (text) => revalidate() && sellerChoice === text && sellerEligible(text),
      chooseSeller: (question, ordinal) => {
        if (!revalidate() || (question !== undefined && !sellerEligible(question))) return;
        anonymousReturn?.dismiss();
        clearSignInNotice();
        sellerChoice = question;
        sellerOrdinal = ordinal;
        publish();
      },
      prepareReturn: (entry) => {
        if (clearSignInNotice() && active) publish();
        const intent = returnIntent();
        return !!intent && (admission.prepareReturn?.(intent, entry) ?? false);
      },
      navigateReturn: entry => {
        if (clearSignInNotice() && active) publish();
        if (abort || unsaved) return false;
        const intent = returnIntent();
        return !!intent && (admission.navigateReturn?.(intent, entry) ?? false);
      },
      discardRestored: () => {
        if (!revalidate()) return;
        recovery?.dismiss();
        restoredQuestion = undefined;
        returnedDraft.current = null;
        publish();
      },
      sendSeller: (copy, expectedText, ordinal) => void sendSeller(copy, expectedText, ordinal),
      stillCurrent: () => revalidate(),
      ask: questionLocale => void ask(questionLocale),
      retry: (interrupt) => {
        if (!unsaved) return;
        saveTerminal(interrupt ? { type: 'interrupt-turn', ordinal: unsaved.ordinal, privateReply: unsaved.privateReply } : unsaved);
      },
    };
    const hide = () => {
      if (active) suspend();
      else setView({ snapshot: null });
    };
    const unsubscribe = useAuthStore.subscribe(() => {
      if (!bindingIsCurrent()) {
        revalidate();
        hide();
      }
    });
    const checkLifecycle = () => { revalidate(); };
    window.addEventListener('focus', checkLifecycle);
    if (qualified) window.addEventListener('popstate', checkLifecycle);
    window.addEventListener('pageshow', checkLifecycle);
    window.addEventListener('pagehide', hide);
    document.addEventListener('visibilitychange', checkLifecycle);
    if (restored?.independentQuestion && snapshot?.draftRevision === 0) {
      accept({ type: 'edit-question', question: restored.independentQuestion });
    }
    const stopWidgetDraft = recovery || admission.requirePreparedReturn ? undefined : registerListingWidgetDraft(() =>
      active && bindingIsCurrent() && snapshot?.draft.question && !isListingQuestionProtected(snapshot, snapshot.draft.question)
        ? { scope, question: snapshot.draft.question } : undefined);
    scheduleExpiry();
    publish();
    return () => {
      stopWidgetDraft?.();
      unsubscribe();
      window.removeEventListener('focus', checkLifecycle);
      if (qualified) window.removeEventListener('popstate', checkLifecycle);
      window.removeEventListener('pageshow', checkLifecycle);
      window.removeEventListener('pagehide', hide);
      document.removeEventListener('visibilitychange', checkLifecycle);
      if (active) {
        // Give an authoritative retirement observed during replacement a chance to clean up.
        checkpoint.read();
        release();
      }
    };
  }, [admission, accountId, destination, hydrated, isAuthenticated, listingId, owner]);

  const { snapshot, draft, expired, writeFailed, unsavedTurn, sellerChoice, restoredQuestion, sellerPending, sellerUnconfirmed,
    sellerConflict, sellerError, inquiryId, signInNotStarted, turnNotice } = admission?.qualifiedClock && !admission.recovery && !visible
    ? { snapshot: null, expired: view.expired } : view;
  // This tab's own text after a reload in a two-tab conflict: read-only, never saved, shown only while visible.
  const heldQuestion = !snapshot && !admission && visible && held?.listingId === listingId && held.destination === destination
    ? held.question : undefined;
  const entryWithdrawn = Boolean(initialInput && withdrawnEntry?.entry === initialInput
    && withdrawnEntry.question === initialInput.question);
  const entryText = initialInput && !entryWithdrawn ? initialInput.question : '';
  const question = snapshot?.draft.question ?? heldQuestion
    ?? (expired ? (visible ? draft ?? '' : '') : entryText);
  function editQuestion(text: string) {
    const current = controls.current;
    if (current && current.admission === admission) current.accept({ type: 'edit-question', question: text });
    else if (!expired && initialEditable) admissionInput?.edit(resource, text);
  }
  const readOnly = expired || heldQuestion !== undefined || (!snapshot && !initialEditable);
  useEvaluationQuestion(questionField, editQuestion, !readOnly);
  const showWriterConflict = writerConflict && (snapshot !== null || Boolean(expired && question));
  const showStatus = !returnHold && !snapshot && heldQuestion === undefined && (!initialEditable || Boolean(initialInput));
  // Ended, or unavailable in this tab (not merely opening): the customer either copies their own text or reads on.
  const endedOrUnavailable = showStatus && (Boolean(expired) || !initialInput?.pending);
  const copyResult = copied?.text === question ? copied.result : undefined;
  // Copies only the text this tab shows in its question field. A refused clipboard selects it for the reader.
  // Authority is checked again right before the clipboard write and right before selecting the field: when it is
  // gone nothing is copied or selected, and the text and this action are withdrawn.
  const heldSource = heldQuestion !== undefined ? held : undefined;
  const shownAdmission = snapshot ? admission : null;
  const shownEntry = !snapshot && heldQuestion === undefined && !expired && initialInput && !initialInput.pending
    ? initialInput : undefined;
  const copyAuthorized = (text: string) => {
    if (heldSource) return heldSource.stillCurrent() && heldSource.question === text;
    if (shownAdmission) {
      const current = controls.current;
      return Boolean(current && current.admission === shownAdmission && current.stillCurrent());
    }
    if (expired) {
      const hold = expiredHold.current;
      if (hold && hold.admission === admission && hold.text === text && draft === text && hold.current()) return true;
      // Gone, stale or no longer visible: withdraw the text and its action without extending anything.
      hold?.withdraw();
      setView(current => current.expired && current.draft === text
        ? { snapshot: null, expired: true, sellerUnconfirmed: current.sellerUnconfirmed } : current);
      setCopied(undefined);
      return false;
    }
    if (shownEntry) {
      if (shownEntry.question === text && isVisible() && admissionInput?.entryCurrent?.(resource, text) === true) return true;
      setWithdrawnEntry({ entry: shownEntry, question: shownEntry.question });
      setCopied(undefined);
    }
    return false;
  };
  const copyOwnQuestion = async () => {
    const text = question;
    if (!text.trim() || !copyAuthorized(text)) return;
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(text);
      setCopied({ text, result: 'copied' });
    } catch {
      if (!copyAuthorized(text)) return;
      const field = questionField.current;
      if (field && field.value === text) {
        field.focus();
        field.select();
      }
      setCopied({ text, result: 'selected' });
    }
  };
  const copyOwnQuestionAction = question.trim() ? <div className="mt-2">
    <button type="button" onClick={() => void copyOwnQuestion()}
      className="min-h-11 rounded-lg border border-[#3F51B5] px-3 py-2 text-sm font-medium text-[#3F51B5]">
      {copy.copyOwnQuestion}
    </button>
    {copyResult && <p role="status" className="mt-1">
      {copyResult === 'copied' ? copy.ownQuestionCopied : copy.ownQuestionSelected}
    </p>}
  </div> : null;
  const pending = snapshot?.turns.at(-1)?.result.kind === 'pending';
  const sellerButton = (text: string, ordinal?: number) => {
    if (admission?.recovery || isListingQuestionProtected(snapshot, text)) return null;
    const lengthIssue = sellerQuestionLengthIssue(text);
    if (lengthIssue) return <p className="mt-2 text-sm">{copy[lengthIssue]}</p>;
    const tooLong = sellerQuestionTooLong(snapshot, text);
    return <>{tooLong && <p className="mt-2 text-sm">{copy.sellerTooLong}</p>}
      <SellerQuestionButton copy={copy} signedIn={isAuthenticated}
        disabled={!!(tooLong || sellerPending || sellerUnconfirmed || sellerConflict || inquiryId || pending || unsavedTurn)}
        onClick={() => {
          const currentControls = controls.current;
          if (!currentControls || currentControls.admission !== admission) return;
          if (isAuthenticated) currentControls.sendSeller(copy, text, ordinal);
          else currentControls.chooseSeller(text, ordinal);
        }} />
    </>;
  };
  if (ordinary && !admission && !snapshot && !initialEditable && !returnHold && !held && !expired && !sellerUnconfirmed) {
    if (initialInput?.refused && !initialInput.pending && !entryWithdrawn
      && admissionInput?.entryCurrent?.(resource, initialInput.question)) return ordinary(initialInput.question);
    if (!initialInput && admissionInput?.canUseOrdinary?.(resource)) return ordinary();
  }

  return (
    <section className="rounded-xl border border-gray-200 p-6">
      <h3 id="ask-a-question" tabIndex={-1} className="scroll-mt-24 font-semibold text-gray-900 mb-3">{copy.askQuestionTitle}</h3>
      {snapshot && !isAuthenticated && (
        <p className="text-sm text-gray-500 mb-4">
          {copy.sellerGuidance}
        </p>
      )}
      {!!snapshot?.turns.length && (
        <ol aria-label={copy.privateQaLabel} aria-live="polite" className="max-h-80 overflow-y-auto mb-4 space-y-3">
          {snapshot.turns.map(({ ordinal, question, result }) => (
            <li key={ordinal} className="rounded-lg border border-gray-200 p-3 text-sm">
              <p className="mb-2 whitespace-pre-wrap">{question}</p>
              {result.kind === 'answered' && <AllAIMarkdown theme="light">{result.answer}</AllAIMarkdown>}
              {result.kind === 'fallback' && (isListingSellerFallback(result.outcome)
                ? <>
                    <p>{result.outcome === 'retrieval_unavailable' ? copy.retrievalUnavailable : copy.noAnswer}</p>
                    <PublicListingLinks copy={copy} {...links} />
                  </>
                : <p>{resources.safeOutcomes[result.outcome]}</p>)}
              {result.kind === 'interrupted' && <p>{turnNotice?.ordinal !== ordinal ? copy.turnInterrupted
                : turnNotice.conflict === 'pending' ? copy.turnStillAnswering : copy.turnBusy}</p>}
              {result.kind === 'failed' && <p>{resources.listingRecovery.retrievalUnavailable}</p>}
              {result.kind === 'pending' && !unsavedTurn && <p>{copy.checkingPublicInformation}</p>}
              {result.kind !== 'pending' && sellerButton(question, ordinal)}
              {['fallback', 'failed', 'interrupted'].includes(result.kind) && (
                <button type="button" className="mt-2 text-[#3F51B5] underline"
                  onClick={() => controls.current?.accept({ type: 'recover-question', ordinal, draftRevision: snapshot.draftRevision })}>
                  {copy.useThisQuestion}
                </button>
              )}
            </li>
          ))}
        </ol>
      )}
      {returnHold && <div className="mb-3 text-sm">
        <p role="status">{returnHold.canceling ? copy.sellerAuthCanceling : copy.sellerAuthPending}</p>
        <button type="button" disabled={returnHold.canceling} onClick={returnHold.cancel} className="min-h-11 underline">
          {copy.cancel}
        </button>
      </div>}
      {!returnHold && heldQuestion !== undefined && <div className="mb-3 text-sm text-gray-700">
        <p role="alert">{isAuthenticated ? copy.writerConflictReloadedSignedIn : copy.writerConflictReloaded}</p>
        {copyOwnQuestionAction}
      </div>}
      {showStatus && <div className="mb-3 text-sm text-gray-700">
        <p role="status">
          {expired ? (draft && question ? copy.qaEndedWithDraft : copy.qaEnded)
            : initialInput?.pending ? copy.openingQa
              : question.trim() ? copy.qaUnavailableWithText : copy.qaUnavailable}
        </p>
        {endedOrUnavailable && !question.trim() && <div className="mt-1 flex flex-wrap items-center gap-x-3">
          <ListingDetailsLink copy={copy} />
          <PublicListingLinks copy={copy} {...links} />
        </div>}
      </div>}
      <textarea ref={questionField} aria-label={copy.questionLabel} autoComplete="off" rows={3} value={question}
        readOnly={readOnly}
        onChange={event => editQuestion(event.target.value)}
        placeholder={copy.questionPlaceholder}
        className="w-full scroll-mt-32 rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5]"
      />
      {snapshot && (
        <button type="button" disabled={pending || !question.trim()} onClick={() => controls.current?.ask(locale)}
          className="mt-3 w-full rounded-lg bg-[#3F51B5] px-4 py-2.5 text-sm font-medium text-white disabled:opacity-50">
          {copy.askAllAI}
        </button>
      )}
      {endedOrUnavailable && !showWriterConflict && copyOwnQuestionAction}
      {snapshot && question.trim() && !snapshot.turns.some(turn => turn.question === question && turn.result.kind !== 'pending')
        && sellerButton(question)}
      {snapshot && restoredQuestion !== undefined && (
        <div className="mt-3 rounded-lg border border-gray-200 p-3 text-sm">
          <p className="font-medium">{copy.sellerDraft}</p>
          <p className="whitespace-pre-wrap break-words">{restoredQuestion}</p>
          {sellerButton(restoredQuestion)}
          <button type="button" className="ml-3 min-h-11 underline" onClick={() => controls.current?.discardRestored()}>{copy.cancel}</button>
        </div>
      )}
      {snapshot && admission && sellerChoice !== undefined && !isAuthenticated && !pending && !unsavedTurn
        && !isListingQuestionProtected(snapshot, sellerChoice) && (
        <SellerQuestionChoice scope={{ listingId, destination, ...listingVisit(admission) }}
          question={sellerChoice} independentQuestion={question === sellerChoice || isListingQuestionProtected(snapshot, question) ? undefined : question} copy={copy}
          current={() => controls.current?.canStageSeller(sellerChoice) ?? false}
          authUnavailable={admission.requirePreparedReturn && !admission.prepareReturn && !admission.navigateReturn}
          notice={signInNotStarted ? copy.signInNotStarted : undefined}
          navigateReturn={admission.navigateReturn ? entry => controls.current?.navigateReturn(entry) ?? false : undefined}
          prepareReturn={admission.prepareReturn ? entry => controls.current?.prepareReturn(entry) ?? false : undefined}
          onCancel={() => controls.current?.chooseSeller()} />
      )}
      {sellerError !== undefined && <p role="alert">{sellerError || copy.sellerSendFailed}</p>}
      {sellerConflict && <p role="alert">{copy.sellerAlreadyExists}{' '}
        <Link href="/dashboard/inquiries" className="underline">{copy.viewInquiries}</Link>
      </p>}
      {sellerUnconfirmed && (!expired || visible) && <p role="status">{copy.sellerUnconfirmed}{' '}
        {!expired && <Link href="/dashboard/inquiries" className="underline">{copy.viewInquiries}</Link>}
      </p>}
      {inquiryId && <p role="status">{copy.sellerSent}{' '}
        <Link href={`/dashboard/inquiries/${encodeURIComponent(inquiryId)}`} className="underline">{copy.viewInquiry}</Link>
      </p>}
      {writeFailed && <p role="alert" className="mt-2 text-sm text-gray-700">{copy.changeNotSaved}</p>}
      {showWriterConflict && <div className="mt-2 text-sm text-gray-700">
        <p role="alert">{isAuthenticated ? copy.writerConflictSignedIn : copy.writerConflict}</p>
        {copyOwnQuestionAction}
      </div>}
      {unsavedTurn && (
        <div className="mt-2 flex gap-3 text-sm text-[#3F51B5]">
          <button type="button" onClick={() => controls.current?.retry(false)}>{copy.retrySavingResult}</button>
          <button type="button" onClick={() => controls.current?.retry(true)}>{copy.keepInterrupted}</button>
        </div>
      )}
    </section>
  );
}
