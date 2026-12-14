'use client';

import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { readAnonymousMessageStream } from '@/api/anonymousChat';
import { useAllAILocale } from '@/components/allai/AllAIContext';
import AllAIMarkdown from '@/components/allai/AllAIMarkdown';
import { authSessionOwner, isAuthSessionOwner, subscribeAuthSessionOwner } from '@/lib/auth-session-owner';
import { MAX_CHECKPOINT_BYTES } from '@/lib/continuity/checkpoint';
import {
  openListingCheckpoint, sameListingScope, type ListingAdmission,
  type ListingSellerContactMethod, type ListingSellerContactState, type ListingSellerContactTarget,
} from '@/lib/continuity/listing';
import type { Action, Snapshot } from '@/lib/continuity/state';
import { anonymousAllAIResources, isAnonymousSafeOutcome, type AnonymousAllAILocale } from '@/lib/i18n/anonymous-allai';
import { listingSellerContactCopy } from '@/lib/i18n/listing-seller-contact';
import { authSessionIdentity, useAuthStore } from '@/store/auth';
import ListingSellerContact from './ListingSellerContact';

type ListingSnapshot = Snapshot<'listing'>;
type TerminalAction = Extract<Action, { type: 'finish-turn' | 'interrupt-turn' }>;
type View = {
  snapshot: ListingSnapshot | null;
  draft?: string;
  writeFailed?: boolean;
  unsavedTurn?: boolean;
};

type ContactSelection = Pick<ListingSellerContactTarget, 'scope' | 'turnOrdinal'>;
type ContactReport = NonNullable<ListingSellerContactState['report']>;
type ContactFlight = {
  target: ListingSellerContactTarget;
  accountId: string | null;
  authOwner: number;
  controller: AbortController;
  previousReport?: ContactReport;
  report?: ContactReport;
  unconfirmed?: boolean;
};
// Turn ordinals identify historical questions within the admission. The draft uses undefined.
type ContactFlights = ReadonlyMap<ContactSelection['turnOrdinal'], ContactFlight>;
const noContact: ListingSellerContactState = { availability: 'unavailable' };
const getNoContact = () => noContact;
const subscribeNoContact = () => () => {};

function contactQuestion(snapshot: ListingSnapshot, ordinal?: number) {
  return ordinal === undefined ? snapshot.draft.question : snapshot.turns.find(turn => turn.ordinal === ordinal)?.question;
}

function matchesContactQuestion(snapshot: ListingSnapshot, target: ListingSellerContactTarget) {
  // Historical text is immutable within this scope. The draft revision at
  // start still binds the intent, but later draft edits do not change the turn.
  return contactQuestion(snapshot, target.turnOrdinal) === target.question
    && (target.turnOrdinal === undefined ? target.draftRevision === snapshot.draftRevision
      : target.draftRevision <= snapshot.draftRevision);
}

function reconcilesContact(flight: ContactFlight, report: ContactReport) {
  const { target } = flight;
  return report !== flight.previousReport && target.turnOrdinal === report.target.turnOrdinal
    && target.draftRevision === report.target.draftRevision && target.question === report.target.question
    && sameListingScope(target.scope, report.target.scope);
}

const ATTEMPT_TIMEOUT_MS = 45_000;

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
  const destination = `/listings/${encodeURIComponent(listingSlug)}`;
  const [view, setView] = useState<View>({ snapshot: null });
  const adapter = admission?.sellerContact;
  const contact = useSyncExternalStore(adapter?.subscribe ?? subscribeNoContact, adapter?.getSnapshot ?? getNoContact, getNoContact);
  const contactCopy = listingSellerContactCopy[locale];
  const [selection, setSelection] = useState<ContactSelection>();
  const [contactFlights, setContactFlights] = useState<ContactFlights>(() => new Map());
  const flights = useRef(contactFlights);

  function updateContactFlights(next: ContactFlights) {
    flights.current = next;
    setContactFlights(next);
  }

  function saveContactFlight(active: ContactFlight) {
    updateContactFlights(new Map(flights.current).set(active.target.turnOrdinal, active));
  }

  function disarmContact(active?: ContactFlight) {
    if (!active || active.unconfirmed) return;
    // The adapter may still reconcile a command that was already issued.
    saveContactFlight({ ...active, unconfirmed: true });
    active.controller.abort();
  }

  function invalidateContactFlights(keep: (active: ContactFlight) => boolean = () => false) {
    const current = flights.current;
    const next = new Map(current);
    const invalidated: ContactFlight[] = [];
    for (const [ordinal, active] of current) {
      if (keep(active)) continue;
      next.delete(ordinal);
      invalidated.push(active);
    }
    if (!invalidated.length) return;
    updateContactFlights(next);
    for (const active of invalidated) active.controller.abort();
  }

  const suspendedAdmissions = useRef(new WeakSet<ListingAdmission>());
  const controls = useRef<{
    accept: (action: Action) => ListingSnapshot | null;
    current: () => ListingSnapshot | null;
    ask: (locale: AnonymousAllAILocale) => void;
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
      setView({ snapshot, writeFailed, unsavedTurn: Boolean(unsaved) });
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
      // The provider decides whether an anonymous-to-authenticated return belongs to the armed attempt.
      if (sameBinding || accountId !== null || result.status === 'expired' || result.status === 'revoked') invalidateContactFlights();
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
        if (result.snapshot.draftRevision !== snapshot?.draftRevision) {
          const next = result.snapshot;
          invalidateContactFlights(active => matchesContactQuestion(next, active.target));
          for (const active of flights.current.values()) disarmContact(active);
        }
        snapshot = result.snapshot;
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

    controls.current = {
      accept,
      current: () => revalidate() ? snapshot : null,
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

  const { snapshot, draft, writeFailed, unsavedTurn } = view;
  const scope = admission?.options.scope;
  useLayoutEffect(() => {
    invalidateContactFlights(active => !(active.target.scope.resourceId !== listingId || active.target.scope.destination !== destination
      || (scope && (!sameListingScope(active.target.scope, scope) || contact.availability !== 'ready'))
      || (active.accountId !== null && (active.accountId !== accountId || active.authOwner !== owner))
      || (!scope && active.accountId === accountId)
      || (snapshot && !matchesContactQuestion(snapshot, active.target))));
    for (const active of flights.current.values()) {
      if (snapshot && snapshot.draftRevision !== active.target.draftRevision) disarmContact(active);
    }
    if (selection && (selection.scope.resourceId !== listingId || selection.scope.destination !== destination
      || (scope && !sameListingScope(selection.scope, scope)))) {
      setSelection(undefined);
    }
  }, [scope, listingId, destination, contact.availability, accountId, owner, selection, snapshot]);

  useLayoutEffect(() => {
    // An authenticated return may temporarily have no checkpoint to listen for interruption.
    const hide = () => invalidateContactFlights();
    window.addEventListener('pagehide', hide);
    return () => {
      window.removeEventListener('pagehide', hide);
      const current = flights.current;
      flights.current = new Map();
      for (const active of current.values()) active.controller.abort();
    };
  }, []);

  const question = snapshot?.draft.question ?? draft ?? '';
  const lastTurn = snapshot?.turns.at(-1);
  const pending = lastTurn?.result.kind === 'pending';
  const scopedReport = contact.report && snapshot && scope && contact.report.accountId === accountId
    && contact.report.authOwner === owner && sameListingScope(scope, contact.report.target.scope)
    && (contact.report.outcome !== 'delivered' || accountId !== null)
    && matchesContactQuestion(snapshot, contact.report.target)
    ? contact.report : undefined;
  useLayoutEffect(() => {
    if (!scopedReport || contact.availability !== 'ready') return;
    const active = flights.current.get(scopedReport.target.turnOrdinal);
    // The adapter exposes one report at a time, including for deselected questions.
    if (active && active.report !== scopedReport && reconcilesContact(active, scopedReport)) {
      saveContactFlight({ ...active, report: scopedReport });
    }
  }, [scopedReport, contact.availability]);

  const selected = selection ?? scopedReport?.target;
  const selectedQuestion = snapshot && selected && scope && sameListingScope(selected.scope, scope)
    ? contactQuestion(snapshot, selected.turnOrdinal) : undefined;
  const selectedFlight = selected && contactFlights.get(selected.turnOrdinal);
  let report = scopedReport && scopedReport.target.turnOrdinal === selected?.turnOrdinal ? scopedReport : undefined;
  if (selectedFlight && (!report || !reconcilesContact(selectedFlight, report))) {
    const retained = selectedFlight.report;
    report = retained && retained.accountId === accountId && retained.authOwner === owner ? retained : undefined;
  }
  const outcome = report?.outcome ?? (selectedFlight?.unconfirmed ? 'unknown' : undefined);
  const locked = Boolean(selectedFlight && !report) || outcome === 'pending' || outcome === 'unknown';

  function selectContact(turnOrdinal?: number) {
    if (!scope || !controls.current?.current()) return;
    if (selected && (selected.turnOrdinal !== turnOrdinal || !sameListingScope(selected.scope, scope))) {
      disarmContact(flights.current.get(selected.turnOrdinal));
    }
    setSelection({ scope, turnOrdinal });
  }

  async function sendContact(method: ListingSellerContactMethod) {
    if (!adapter || !selected || !scope || !selectedQuestion?.trim() || !snapshot || locked
      || accountId === undefined || !isAuthSessionOwner(owner) || (method.kind === 'signed-in') !== isAuthenticated) return;
    const current = controls.current?.current();
    if (!current || current.draftRevision !== snapshot.draftRevision
      || selectedQuestion !== contactQuestion(current, selected.turnOrdinal)) return;
    const latest = adapter.getSnapshot();
    const active = flights.current.get(selected.turnOrdinal);
    if (latest.availability !== 'ready' || active !== selectedFlight
      || latest.report !== contact.report || outcome === 'delivered') return;

    const target = { scope, question: selectedQuestion, draftRevision: current.draftRevision, turnOrdinal: selected.turnOrdinal };
    const controller = new AbortController();
    saveContactFlight({ controller, target, accountId, authOwner: owner, previousReport: report });
    active?.controller.abort();
    try {
      await adapter.start({ target, method, accountId, authOwner: owner, request_seller: true }, controller.signal);
    } catch {
      // A provider exception does not establish whether a command was issued.
      const active = flights.current.get(target.turnOrdinal);
      if (active?.controller === controller) disarmContact(active);
    }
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
              <p className="mb-2 whitespace-pre-wrap">{question}</p>
              {result.kind === 'answered' && <AllAIMarkdown theme="light">{result.answer}</AllAIMarkdown>}
              {result.kind === 'fallback' && <p>{
                !adapter ? resources.safeOutcomes[result.outcome]
                  : result.outcome === 'no_matches' || result.outcome === 'answer_unverified' ? resources.listingRecovery.noAnswer
                    : result.outcome === 'retrieval_unavailable' ? resources.listingRecovery.retrievalUnavailable
                      : resources.safeOutcomes[result.outcome]
              }</p>}
              {result.kind === 'interrupted' && <p>allAI did not finish answering this question.</p>}
              {result.kind === 'failed' && <p>{resources.listingRecovery.retrievalUnavailable}</p>}
              {result.kind === 'pending' && !unsavedTurn && <p>{'Checking public information…'}</p>}
              {['fallback', 'failed', 'interrupted'].includes(result.kind) && (
                <div className="mt-2 flex flex-wrap gap-3 text-[#3F51B5]">
                  <button type="button" className="underline" onClick={() => selectContact(ordinal)}>
                    {contactCopy.passQuestion}
                  </button>
                  <button type="button" className="underline"
                    onClick={() => controls.current?.accept({ type: 'recover-question', ordinal, draftRevision: snapshot.draftRevision })}>
                    Use this question
                  </button>
                </div>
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
      {snapshot && (
        <button type="button" className="mt-3 w-full rounded-lg border border-gray-300 px-4 py-2.5 text-sm font-medium"
          onClick={() => selectContact(question.trim() ? undefined : lastTurn?.ordinal)}>
          {contactCopy.contact}
        </button>
      )}
      {selectedQuestion !== undefined && (
        <ListingSellerContact key={selected?.turnOrdinal ?? 'draft'} locale={locale} question={selectedQuestion}
          signedIn={isAuthenticated} focusOnOpen={Boolean(selection)} availability={contact.availability} outcome={outcome} locked={locked} onSend={sendContact}
        />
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
