'use client';

import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { createInquiry } from '@/api/conversations';
import { registerListingWidgetDraft, takeListingSellerDraft } from '@/lib/continuity/listing-seller-draft';
import { PublicListingLinks, SellerQuestionButton, SellerQuestionChoice, sellerQuestionFailure, type ListingInformationLinks } from '@/components/ListingSellerQuestion';
import { readAnonymousMessageStream } from '@/api/anonymousChat';
import { useAllAILocale } from '@/components/allai/AllAIContext';
import AllAIMarkdown from '@/components/allai/AllAIMarkdown';
import { authSessionOwner, isAuthSessionOwner, subscribeAuthSessionOwner } from '@/lib/auth-session-owner';
import { MAX_CHECKPOINT_BYTES } from '@/lib/continuity/checkpoint';
import { openListingCheckpoint, type ListingAdmission } from '@/lib/continuity/listing';
import type { Action, Snapshot } from '@/lib/continuity/state';
import { anonymousAllAIResources, isAnonymousSafeOutcome, isListingSellerFallback, type AnonymousAllAILocale } from '@/lib/i18n/anonymous-allai';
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
  sellerConflict?: boolean;
  sellerError?: string;
  inquiryId?: string;
};

function sellerQuestionTooLong(snapshot: ListingSnapshot | null, question: string) {
  return snapshot?.turns.some(turn => turn.question.trim() === question.trim()
    && turn.result.kind === 'fallback' && turn.result.outcome === 'message_too_long') ?? false;
}

function listingVisit(admission: ListingAdmission) {
  const { flowId, visitId, generation } = admission.options.scope;
  return { flowId, visitId, generation };
}

const ATTEMPT_TIMEOUT_MS = 45_000;

export default function SealedListingQuestions({ admission, listingId, listingSlug, ...links }: ListingInformationLinks & {
  admission: ListingAdmission | null;
  listingId: string;
  listingSlug: string;
}) {
  const { hydrated, isAuthenticated, user } = useAuthStore();
  const accountId = isAuthenticated ? user?.id : null;
  const owner = useSyncExternalStore(subscribeAuthSessionOwner, authSessionOwner, authSessionOwner);
  const locale = useAllAILocale();
  const resources = anonymousAllAIResources(locale);
  const copy = resources.listingRecovery;
  const destination = `/listings/${encodeURIComponent(listingSlug)}`;
  const [view, setView] = useState<View>({ snapshot: null });
  const returnedDraft = useRef<{ admission: ListingAdmission; question: string }>(null);
  const suspendedAdmissions = useRef(new WeakSet<ListingAdmission>());
  const controls = useRef<{
    admission: ListingAdmission;
    accept: (action: Action) => ListingSnapshot | null;
    ask: (locale: AnonymousAllAILocale) => void;
    retry: (interrupt: boolean) => void;
    chooseSeller: (question?: string) => void;
    discardRestored: () => void;
    canStageSeller: (question: string) => boolean;
    sendSeller: (expectedText: string, ordinal?: number, sourceRevision?: number) => void;
  }>(null);

  useLayoutEffect(() => {
    const bindingIsCurrent = () => {
      const auth = useAuthStore.getState();
      return auth.hydrated && isAuthSessionOwner(owner) && auth.isAuthenticated === isAuthenticated
        && authSessionIdentity(auth) === accountId;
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
    const scope = { listingId, destination, ...listingVisit(admission) };
    const { streamQuestion } = admission;
    const suspendAdmission = () => {
      suspendedAdmissions.current.add(admission);
      returnedDraft.current = null;
    };
    const now = admission.options.now ?? Date.now;
    let active = true;
    let expiryTimer: ReturnType<typeof setTimeout>;
    let scheduledDeadline: number | undefined;
    let snapshot: ListingSnapshot | null = opened.snapshot;
    let abort: (() => void) | undefined;
    let unsaved: TerminalAction | undefined;
    let writeFailed = false;
    let sellerChoice: string | undefined;
    const restored = returnedDraft.current?.admission !== admission ? takeListingSellerDraft(scope) : undefined;
    if (returnedDraft.current?.admission !== admission) {
      returnedDraft.current = restored?.question !== undefined ? { admission, question: restored.question } : null;
    }
    let restoredQuestion = returnedDraft.current?.question;
    let sellerRequest: AbortController | undefined;
    let sellerUnconfirmed = false;
    let sellerConflict = false;
    let sellerError: string | undefined;
    let inquiryId: string | undefined;

    function publish() {
      setView({ snapshot, writeFailed, unsavedTurn: Boolean(unsaved), sellerChoice,
        restoredQuestion, sellerPending: Boolean(sellerRequest), sellerUnconfirmed, sellerConflict, sellerError, inquiryId });
    }

    function release() {
      active = false;
      controls.current = null;
      snapshot = null;
      sellerChoice = undefined;
      restoredQuestion = undefined;
      unsaved = undefined;
      abort?.();
      sellerRequest?.abort();
      clearTimeout(expiryTimer);
      checkpoint.release();
    }

    function suspend() {
      if (!active) return;
      suspendAdmission();
      release();
      setView({ snapshot: null });
    }

    function revalidate() {
      if (!active) return false;
      const result = checkpoint.read();
      const sameBinding = bindingIsCurrent();
      if (result.status === 'active' && sameBinding) {
        scheduleExpiry();
        return true;
      }
      const draft = sameBinding && result.status === 'expired' && result.unsentDraft && 'question' in result.unsentDraft
        ? result.unsentDraft.question : undefined;
      if (draft !== undefined) {
        // The expired handle has dropped its history and key. Keep checking
        // the binding while its live-only draft is visible.
        suspendAdmission();
        controls.current = null;
        snapshot = null;
        unsaved = undefined;
        abort?.();
        clearTimeout(expiryTimer);
        setView({ snapshot: null, draft });
      } else {
        suspend();
      }
      return false;
    }

    function scheduleExpiry() {
      const deadline = checkpoint.deadline();
      if (scheduledDeadline === deadline) return;
      clearTimeout(expiryTimer);
      scheduledDeadline = deadline;
      expiryTimer = setTimeout(() => {
        scheduledDeadline = undefined;
        revalidate();
      }, Math.max(0, deadline - now()));
    }

    function accept(action: Action) {
      if (!active || !bindingIsCurrent()) return null;
      const result = checkpoint.accept(action);
      scheduleExpiry();
      if (result.status === 'accepted' && result.snapshot.kind === 'listing') {
        snapshot = result.snapshot;
        if (action.type === 'edit-question') sellerChoice = undefined;
        writeFailed = false;
        publish();
        return snapshot;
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
      if (abort || unsaved || !revalidate()) return;
      const begun = accept({ type: 'begin-turn' });
      const turn = begun?.turns.at(-1);
      if (!turn) return;
      const { ordinal } = turn;
      const controller = new AbortController();
      let answer = '';
      let oversized = false;
      let receivedAnswer = false;
      let correctingAnswer = false;
      let timer: ReturnType<typeof setTimeout>;
      const stop = () => {
        clearTimeout(timer);
        abort = undefined;
        controller.abort();
      };
      const current = () => active && abort === stop && bindingIsCurrent();
      const complete = (result?: Extract<TerminalAction, { type: 'finish-turn' }>['result']) => {
        if (!current()) return;
        stop();
        const terminal = result ?? (correctingAnswer ? { kind: 'failed' } as const : undefined);
        saveTerminal(terminal ? { type: 'finish-turn', ordinal, result: terminal } : { type: 'interrupt-turn', ordinal });
      };
      abort = stop;
      timer = setTimeout(() => complete(), ATTEMPT_TIMEOUT_MS);
      let reading = false;
      try {
        const response = await streamQuestion(turn.question.trim(), questionLocale, controller.signal);
        if (!current()) {
          if ('body' in response) await response.body.cancel();
          return;
        }
        if ('outcome' in response) {
          complete(isAnonymousSafeOutcome(response.outcome) ? { kind: 'fallback', outcome: response.outcome } : { kind: 'failed' });
          return;
        }
        reading = true;
        await readAnonymousMessageStream(response.body, (event, name) => {
          if (!current()) return;
          const type = name ?? event.type;
          if (correctingAnswer) {
            if (type === 'done') {
              complete(event.outcome === 'answer_unverified'
                ? { kind: 'fallback', outcome: event.outcome } : { kind: 'failed' });
            }
          } else if (event.error || type === 'error') {
            // The feedback error can follow a provisional answer. Only the
            // final done event carries the typed correction.
            if (receivedAnswer) {
              answer = '';
              correctingAnswer = true;
            } else {
              complete({ kind: 'failed' });
            }
          } else if ((type === 'safe_failure' || type === 'done') && isAnonymousSafeOutcome(event.outcome)) {
            complete({ kind: 'fallback', outcome: event.outcome });
          } else if (type === 'done') {
            if (event.outcome === 'answer' && answer.trim() && !oversized) complete({ kind: 'answered', answer });
            else complete({ kind: 'failed' });
          } else if (type === 'answer' || type === 'delta') {
            const text = event.text ?? event.chunk;
            if (typeof text !== 'string') return;
            if (type === 'answer') receivedAnswer = true;
            const next = type === 'answer' ? text : answer + text;
            oversized = (type === 'delta' && oversized) || next.length > MAX_CHECKPOINT_BYTES;
            answer = oversized ? '' : next;
          }
        }, ATTEMPT_TIMEOUT_MS + 1, controller.signal);
        complete();
      } catch {
        complete(reading ? undefined : { kind: 'failed' });
      }
    }

    function canSelectSellerQuestion(text: string, ordinal?: number) {
      if (!text.trim() || abort || unsaved || sellerQuestionTooLong(snapshot, text)) return false;
      if (ordinal === undefined) return text === restoredQuestion || text === snapshot?.draft.question;
      return snapshot?.turns.some(turn => turn.ordinal === ordinal && turn.question === text && turn.result.kind !== 'pending');
    }

    async function sendSeller(exactQuestion: string, ordinal?: number, sourceRevision?: number) {
      if (!revalidate() || !isAuthenticated || !accountId || sellerRequest || sellerUnconfirmed || sellerConflict || inquiryId
        || !canSelectSellerQuestion(exactQuestion, ordinal)) return;
      const controller = new AbortController();
      sellerRequest = controller;
      sellerError = undefined;
      publish();
      try {
        const inquiry = await createInquiry(listingId, exactQuestion, true, controller.signal);
        if (!revalidate()) return;
        inquiryId = inquiry.id;
        if (restoredQuestion === exactQuestion) {
          restoredQuestion = undefined;
          returnedDraft.current = null;
        }
        if (snapshot?.draft.question === exactQuestion && snapshot.draftRevision === sourceRevision) {
          accept({ type: 'edit-question', question: '' });
        }
      } catch (error) {
        if (!revalidate()) return;
        const failure = sellerQuestionFailure(error);
        if (failure.kind === 'unconfirmed') sellerUnconfirmed = true;
        else if (failure.kind === 'conflict') sellerConflict = true;
        else sellerError = failure.message;
      } finally {
        if (active && snapshot) {
          sellerRequest = undefined;
          publish();
        }
      }
    }

    controls.current = {
      admission,
      accept,
      canStageSeller: (text) => revalidate() && sellerChoice === text
        && !abort && !unsaved && !sellerQuestionTooLong(snapshot, text),
      chooseSeller: (question) => {
        if (!revalidate() || (question !== undefined && (abort || unsaved || sellerQuestionTooLong(snapshot, question)))) return;
        sellerChoice = question;
        publish();
      },
      discardRestored: () => {
        if (!revalidate()) return;
        restoredQuestion = undefined;
        returnedDraft.current = null;
        publish();
      },
      sendSeller: (expectedText, ordinal, sourceRevision) => void sendSeller(expectedText, ordinal, sourceRevision),
      ask: questionLocale => void ask(questionLocale),
      retry: (interrupt) => {
        if (!unsaved) return;
        saveTerminal(interrupt ? { type: 'interrupt-turn', ordinal: unsaved.ordinal } : unsaved);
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
    window.addEventListener('focus', revalidate);
    window.addEventListener('pageshow', revalidate);
    window.addEventListener('pagehide', hide);
    document.addEventListener('visibilitychange', revalidate);
    if (restored?.independentQuestion && snapshot?.draftRevision === 0) {
      accept({ type: 'edit-question', question: restored.independentQuestion });
    }
    const stopWidgetDraft = registerListingWidgetDraft(() =>
      active && bindingIsCurrent() && snapshot?.draft.question ? { scope, question: snapshot.draft.question } : undefined);
    scheduleExpiry();
    publish();
    return () => {
      stopWidgetDraft();
      unsubscribe();
      window.removeEventListener('focus', revalidate);
      window.removeEventListener('pageshow', revalidate);
      window.removeEventListener('pagehide', hide);
      document.removeEventListener('visibilitychange', revalidate);
      if (active) {
        // Give an authoritative retirement observed during replacement a chance to clean up.
        checkpoint.read();
        release();
      }
    };
  }, [admission, accountId, destination, hydrated, isAuthenticated, listingId, owner]);

  const { snapshot, draft, writeFailed, unsavedTurn, sellerChoice, restoredQuestion, sellerPending, sellerUnconfirmed,
    sellerConflict, sellerError, inquiryId } = view;
  const question = snapshot?.draft.question ?? draft ?? '';
  const pending = snapshot?.turns.at(-1)?.result.kind === 'pending';
  const sellerButton = (text: string, ordinal?: number, sourceRevision?: number) => {
    const tooLong = sellerQuestionTooLong(snapshot, text);
    return <>{tooLong && <p className="mt-2 text-sm">{copy.sellerTooLong}</p>}
      <SellerQuestionButton copy={copy} signedIn={isAuthenticated}
        disabled={!!(tooLong || sellerPending || sellerUnconfirmed || sellerConflict || inquiryId || pending || unsavedTurn)}
        onClick={() => {
          const currentControls = controls.current;
          if (!currentControls || currentControls.admission !== admission) return;
          if (isAuthenticated) currentControls.sendSeller(text, ordinal, sourceRevision);
          else currentControls.chooseSeller(text);
        }} />
    </>;
  };
  return (
    <section className="rounded-xl border border-gray-200 p-6">
      <h3 id="ask-a-question" tabIndex={-1} className="scroll-mt-24 font-semibold text-gray-900 mb-3">Ask a Question</h3>
      {snapshot && !isAuthenticated && (
        <p className="text-sm text-gray-500 mb-4">
          {copy.sellerGuidance}
        </p>
      )}
      {!!snapshot?.turns.length && (
        <ol aria-label="Private listing Q&A" aria-live="polite" className="max-h-80 overflow-y-auto mb-4 space-y-3">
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
              {result.kind === 'interrupted' && <p>allAI did not finish answering this question.</p>}
              {result.kind === 'failed' && <p>{resources.listingRecovery.retrievalUnavailable}</p>}
              {result.kind === 'pending' && !unsavedTurn && <p>{'Checking public information…'}</p>}
              {result.kind !== 'pending' && sellerButton(question, ordinal)}
              {['fallback', 'failed', 'interrupted'].includes(result.kind) && (
                <button type="button" className="mt-2 text-[#3F51B5] underline"
                  onClick={() => controls.current?.accept({ type: 'recover-question', ordinal, draftRevision: snapshot.draftRevision })}>
                  Use this question
                </button>
              )}
            </li>
          ))}
        </ol>
      )}
      {!snapshot && <p role="status" className="mb-3 text-sm text-gray-700">Listing Q&A is unavailable for this session.</p>}
      <textarea aria-label="Your question" autoComplete="off" rows={3} value={question} readOnly={!snapshot}
        onChange={(event) => controls.current?.accept({ type: 'edit-question', question: event.target.value })}
        placeholder="What would you like to know about this dataset?"
        className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5]"
      />
      {snapshot && (
        <button type="button" disabled={pending || !question.trim()} onClick={() => controls.current?.ask(locale)}
          className="mt-3 w-full rounded-lg bg-[#3F51B5] px-4 py-2.5 text-sm font-medium text-white disabled:opacity-50">
          Ask allAI
        </button>
      )}
      {snapshot && question.trim() && !snapshot.turns.some(turn => turn.question === question && turn.result.kind !== 'pending')
        && sellerButton(question, undefined, snapshot.draftRevision)}
      {snapshot && restoredQuestion !== undefined && (
        <div className="mt-3 rounded-lg border border-gray-200 p-3 text-sm">
          <p className="font-medium">{copy.sellerDraft}</p>
          <p className="whitespace-pre-wrap break-words">{restoredQuestion}</p>
          {sellerButton(restoredQuestion)}
          <button type="button" className="ml-3 min-h-11 underline" onClick={() => controls.current?.discardRestored()}>{copy.cancel}</button>
        </div>
      )}
      {snapshot && admission && sellerChoice !== undefined && !isAuthenticated && (
        <SellerQuestionChoice scope={{ listingId, destination, ...listingVisit(admission) }}
          question={sellerChoice} independentQuestion={question === sellerChoice ? undefined : question} copy={copy}
          current={() => controls.current?.canStageSeller(sellerChoice) ?? false}
          onCancel={() => controls.current?.chooseSeller()} />
      )}
      {sellerError !== undefined && <p role="alert">{sellerError || copy.sellerSendFailed}</p>}
      {sellerConflict && <p role="alert">{copy.sellerAlreadyExists}{' '}
        <Link href="/dashboard/inquiries" className="underline">{copy.viewInquiries}</Link>
      </p>}
      {sellerUnconfirmed && <p role="status">{copy.sellerUnconfirmed}{' '}
        <Link href="/dashboard/inquiries" className="underline">{copy.viewInquiries}</Link>
      </p>}
      {inquiryId && <p role="status">{copy.sellerSent}{' '}
        <Link href={`/dashboard/inquiries/${encodeURIComponent(inquiryId)}`} className="underline">{copy.viewInquiry}</Link>
      </p>}
      {writeFailed && <p role="alert" className="mt-2 text-sm text-gray-700">Your last change could not be saved.</p>}
      {unsavedTurn && (
        <div className="mt-2 flex gap-3 text-sm text-[#3F51B5]">
          <button type="button" onClick={() => controls.current?.retry(false)}>Retry saving result</button>
          <button type="button" onClick={() => controls.current?.retry(true)}>Keep question as interrupted</button>
        </div>
      )}
    </section>
  );
}
