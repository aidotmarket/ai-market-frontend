'use client';

import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { readAnonymousMessageStream } from '@/api/anonymousChat';
import { useAllAILocale } from '@/components/allai/AllAIContext';
import AllAIMarkdown from '@/components/allai/AllAIMarkdown';
import ListingSellerContact from '@/components/ListingSellerContact';
import { authSessionOwner, isAuthSessionOwner, subscribeAuthSessionOwner } from '@/lib/auth-session-owner';
import { MAX_CHECKPOINT_BYTES } from '@/lib/continuity/checkpoint';
import { openListingCheckpoint, type ListingAdmission } from '@/lib/continuity/listing';
import { listingContactTarget, sameListingContactScope, type ListingContactSource } from '@/lib/continuity/listing-contact';
import { ListingReceiptContinuity } from '@/lib/continuity/listing-receipts';
import type { Action, Snapshot } from '@/lib/continuity/state';
import { anonymousAllAIResources, isAnonymousSafeOutcome, type AnonymousAllAILocale } from '@/lib/i18n/anonymous-allai';
import { listingContactResources } from '@/lib/i18n/listing-contact';
import { authSessionIdentity, useAuthStore } from '@/store/auth';

type ListingSnapshot = Snapshot<'listing'>;
type TerminalAction = Extract<Action, { type: 'finish-turn' | 'interrupt-turn' }>;
type DraftAction = Extract<Action, { type: 'edit-question' | 'recover-question' }>;
type ContactSource = ListingContactSource | { kind: 'retained'; questionId: string };
type View = {
  snapshot: ListingSnapshot | null;
  binding?: { admission: ListingAdmission; owner: number; accountId: string | null };
  draft?: string;
  writeFailed?: boolean;
  unsavedTurn?: boolean;
};

const ATTEMPT_TIMEOUT_MS = 45_000;
const subscribeInactive = () => () => {};
const inactiveVersion = () => 0;

export default function SealedListingQuestions({ admission, listingId, listingSlug }: {
  admission: ListingAdmission | null;
  listingId: string;
  listingSlug: string;
}) {
  const { hydrated, isAuthenticated, user } = useAuthStore();
  const accountId = isAuthenticated ? user?.id : null;
  const owner = useSyncExternalStore(subscribeAuthSessionOwner, authSessionOwner, authSessionOwner);
  const locale = useAllAILocale();
  const resources = anonymousAllAIResources(locale);
  const contactCopy = listingContactResources[locale];
  const destination = `/listings/${encodeURIComponent(listingSlug)}`;
  const contactId = useId();
  const receipts = useContext(ListingReceiptContinuity);
  const suppliedContact = admission?.sellerContact;
  const adapter = admission && receipts && suppliedContact?.receipts === receipts && suppliedContact.accountId === accountId
    && sameListingContactScope(suppliedContact.scope, admission.options.scope)
    ? suppliedContact : null;
  const [view, setView] = useState<View>({ snapshot: null });
  const [contactSource, setContactSource] = useState<ContactSource | null>(null);
  const contactBinding = useRef<{
    scope: ListingAdmission['options']['scope'];
    credential: string;
    owner: number;
    accountId: string | null;
  }>(null);
  const suspendedAdmissions = useRef(new WeakSet<ListingAdmission>());
  const controls = useRef<{
    accept: (action: Action, onDraftReplaced?: (before: ListingSnapshot) => void) => ListingSnapshot | null;
    ask: (locale: AnonymousAllAILocale, onBegin: (before: ListingSnapshot, ordinal: number) => void) => void;
    current: () => ListingSnapshot | null;
    retry: (interrupt: boolean) => void;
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
      setView({ snapshot: null });
      return;
    }

    const opened = openListingCheckpoint(admission, accountId, bindingIsCurrent);
    if (!opened) {
      setView({ snapshot: null });
      return;
    }
    const binding = { admission, owner, accountId };
    const { scope } = admission.options;
    const previous = contactBinding.current;
    const sameFlow = previous && previous.credential === admission.credential && sameListingContactScope(previous.scope, scope);
    const sameVisitor = sameFlow && (previous.owner === owner && previous.accountId === accountId
      || previous.accountId === null && accountId !== null);
    if (!sameVisitor) setContactSource(null);
    contactBinding.current = { scope, credential: admission.credential, owner, accountId };
    const { checkpoint } = opened;
    const { streamQuestion } = admission;
    const suspendAdmission = () => suspendedAdmissions.current.add(admission);
    const now = admission.options.now ?? Date.now;
    let active = true;
    let expiryTimer: ReturnType<typeof setTimeout>;
    let scheduledDeadline: number | undefined;
    let snapshot: ListingSnapshot | null = opened.snapshot;
    let abort: (() => void) | undefined;
    let unsaved: TerminalAction | undefined;
    let writeFailed = false;

    function publish() {
      setView({ snapshot, binding, writeFailed, unsavedTurn: Boolean(unsaved) });
    }

    function release() {
      active = false;
      controls.current = null;
      snapshot = null;
      unsaved = undefined;
      abort?.();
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

    function accept(action: Action, onDraftReplaced?: (before: ListingSnapshot) => void) {
      if (!active || !bindingIsCurrent()) return null;
      const result = checkpoint.accept(action);
      scheduleExpiry();
      if (result.status === 'accepted' && result.snapshot.kind === 'listing') {
        const before = snapshot;
        snapshot = result.snapshot;
        writeFailed = false;
        publish();
        if (before && before.draftRevision !== snapshot.draftRevision) onDraftReplaced?.(before);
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

    async function ask(questionLocale: AnonymousAllAILocale, onBegin: (before: ListingSnapshot, ordinal: number) => void) {
      if (abort || unsaved || !revalidate() || !snapshot) return;
      const before = snapshot;
      const begun = accept({ type: 'begin-turn' });
      const turn = begun?.turns.at(-1);
      if (!turn) return;
      const { ordinal } = turn;
      onBegin(before, ordinal);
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

    controls.current = {
      accept,
      ask: (questionLocale, onBegin) => void ask(questionLocale, onBegin),
      current: () => revalidate() ? snapshot : null,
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
    scheduleExpiry();
    publish();
    return () => {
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

  const { snapshot, binding, draft, writeFailed, unsavedTurn } = view;
  const question = snapshot?.draft.question ?? draft ?? '';
  const lastTurn = snapshot?.turns.at(-1);
  const pending = lastTurn?.result.kind === 'pending';
  // A replacement adapter must only see snapshots opened for its current visitor and admission.
  const contactActive = snapshot !== null && adapter !== null && hydrated
    && binding?.admission === admission && binding.owner === owner && binding.accountId === accountId
    && admission.options.scope.resourceId === listingId && admission.options.scope.destination === destination;
  const contactReceipts = contactActive ? adapter.receipts : null;
  const receiptVersion = contactReceipts?.getVersion ?? inactiveVersion;
  useSyncExternalStore(contactReceipts?.subscribe ?? subscribeInactive, receiptVersion, receiptVersion);
  const signedInReceipts = adapter?.accountId != null ? contactReceipts : null;
  useEffect(() => {
    void signedInReceipts?.refresh();
  }, [signedInReceipts]);
  // Ask allAI can promote a draft even while the receipt model is disconnected.
  const retainedDrafts = snapshot && contactReceipts ? contactReceipts.retainedDrafts(snapshot.draftRevision)
    .filter(({ question }) => !snapshot.turns.some(({ origin }) => origin && 'draftRevision' in origin
      && origin.draftRevision === question.draftRevision)) : [];
  const retained = contactSource?.kind === 'retained'
    ? retainedDrafts.find(({ question }) => question.id === contactSource.questionId) : undefined;
  const target = retained ? { ...retained, selection: { kind: 'draft', question: retained.question } as const }
    : snapshot && contactReceipts && contactSource && contactSource.kind !== 'retained'
      ? listingContactTarget(snapshot, contactSource) : null;

  function replaceDraft(action: DraftAction) {
    if (!contactReceipts) return controls.current?.accept(action);
    return controls.current?.accept(action, before => {
      const previous = listingContactTarget(before, { kind: 'draft' });
      if (previous.selection.kind === 'draft') contactReceipts.retainUnresolvedDraft(previous);
    });
  }

  function askAllAI() {
    controls.current?.ask(locale, (before, ordinal) => {
      if (contactReceipts) {
        const draft = listingContactTarget(before, { kind: 'draft' });
        if (draft.selection.kind === 'draft') contactReceipts.promote(draft.question, ordinal);
      }
      setContactSource(source => source?.kind === 'draft' ? { kind: 'turn', ordinal } : source);
    });
  }

  function stillSelected() {
    const current = controls.current?.current();
    if (!current || !contactSource || contactSource.kind === 'retained' || !target) return false;
    const selected = listingContactTarget(current, contactSource);
    return selected.question.id === target.question.id && selected.question.draftRevision === target.question.draftRevision
      && selected.text === target.text;
  }

  return (
    <section className="rounded-xl border border-gray-200 p-6">
      <h3 id="ask-a-question" tabIndex={-1} className="scroll-mt-24 font-semibold text-gray-900 mb-3">Ask a Question</h3>
      {snapshot && !isAuthenticated && (
        <p className="text-sm text-gray-500 mb-4">
          allAI answers using public listing information.
        </p>
      )}
      {!!snapshot?.turns.length && (
        <ol aria-label="Private listing Q&A" aria-live="polite" className="max-h-80 overflow-y-auto mb-4 space-y-3">
          {snapshot.turns.map(({ ordinal, question, result }) => (
            <li key={ordinal} className="rounded-lg border border-gray-200 p-3 text-sm">
              <p id={contactActive ? `${contactId}-turn-${ordinal}` : undefined} className="mb-2 whitespace-pre-wrap">{question}</p>
              {result.kind === 'answered' && <AllAIMarkdown theme="light">{result.answer}</AllAIMarkdown>}
              {result.kind === 'fallback' && (
                <p>{contactActive && (result.outcome === 'no_matches' || result.outcome === 'answer_unverified')
                  ? contactCopy.noVerifiedAnswer : resources.safeOutcomes[result.outcome]}</p>
              )}
              {result.kind === 'interrupted' && <p>allAI did not finish answering this question.</p>}
              {result.kind === 'failed' && <p>{resources.listingRecovery.retrievalUnavailable}</p>}
              {result.kind === 'pending' && !unsavedTurn && <p>{'Checking public information…'}</p>}
              {['fallback', 'failed', 'interrupted'].includes(result.kind) && (
                <button type="button" className="mt-2 text-[#3F51B5] underline"
                  onClick={() => {
                    if (replaceDraft({ type: 'recover-question', ordinal, draftRevision: snapshot.draftRevision })) {
                      setContactSource(source => source && { kind: 'draft' });
                    }
                  }}>
                  Use this question
                </button>
              )}
              {contactActive && (
                <button type="button" aria-controls={target ? contactId : undefined} aria-describedby={`${contactId}-turn-${ordinal}`}
                  className="ml-3 mt-2 text-[#3F51B5] underline"
                  onClick={() => setContactSource({ kind: 'turn', ordinal })}>{contactCopy.contactAboutTurn}</button>
              )}
            </li>
          ))}
        </ol>
      )}
      {!snapshot && <p role="status" className="mb-3 text-sm text-gray-700">Listing Q&A is unavailable for this session.</p>}
      <textarea aria-label="Your question" autoComplete="off" rows={3} value={question} readOnly={!snapshot}
        onChange={(event) => replaceDraft({ type: 'edit-question', question: event.target.value })}
        placeholder="What would you like to know about this dataset?"
        className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5]"
      />
      {snapshot && (
        <button type="button" disabled={pending || !question.trim()} onClick={askAllAI}
          className="mt-3 w-full rounded-lg bg-[#3F51B5] px-4 py-2.5 text-sm font-medium text-white disabled:opacity-50">
          Ask allAI
        </button>
      )}
      {contactActive && (
        <button type="button" aria-controls={target ? contactId : undefined}
          className="mt-3 w-full rounded-lg border border-[#3F51B5] px-4 py-2.5 text-sm font-medium text-[#3F51B5]"
          onClick={() => setContactSource(question.trim() || !lastTurn ? { kind: 'draft' } : { kind: 'turn', ordinal: lastTurn.ordinal })}>
          {contactCopy.contact}
        </button>
      )}
      {!!retainedDrafts.length && (
        <ul className="mt-3 space-y-3">
          {retainedDrafts.map(({ question, text }) => {
            const questionId = `${contactId}-draft-${question.draftRevision}`;
            return (
              <li key={question.id} className="rounded-lg border border-gray-200 p-3 text-sm">
                <p id={questionId} className="whitespace-pre-wrap break-words">{text}</p>
                <button type="button" aria-controls={target ? contactId : undefined} aria-describedby={questionId}
                  className="mt-2 text-[#3F51B5] underline" onClick={() => {
                    if (controls.current?.current()) setContactSource({ kind: 'retained', questionId: question.id });
                  }}>{contactCopy.viewContactStatus}</button>
              </li>
            );
          })}
        </ul>
      )}
      {adapter && target && (
        <ListingSellerContact key={target.question.id} id={contactId} adapter={adapter} target={target} readOnly={!!retained}
          locale={locale} stillSelected={stillSelected} />
      )}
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
