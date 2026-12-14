'use client';

import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ListingContactAdapter, ListingContactAuthChoice, ListingContactTarget } from '@/lib/continuity/listing-contact';
import type { ListingReceiptQuestion, ListingReceiptSelection, ListingTurnDraftRevisions } from '@/lib/continuity/listing-receipts';
import type { AnonymousAllAILocale } from '@/lib/i18n/anonymous-allai';
import { listingContactResources } from '@/lib/i18n/listing-contact';

type Retained = { kind: 'retained'; question: ListingReceiptQuestion; text: string };
const actionClass = 'rounded-lg bg-[#3F51B5] px-4 py-2.5 text-sm font-medium text-white disabled:opacity-50';
const canStart = (availability: ReturnType<ListingContactAdapter['readAvailability']>) =>
  availability === 'ready' || availability === 'interrupted';

function selectionFor(target: ListingContactTarget | Retained, draftRevisions?: ListingTurnDraftRevisions): ListingReceiptSelection {
  if (target.kind === 'draft') return { kind: 'draft', question: target.draft.question };
  if (target.kind === 'turn') return { kind: 'turn', ordinal: target.ordinal, draftRevisions };
  return { kind: 'retained', question: target.question };
}

export default function ListingSellerContact({ id, adapter, target, locale, stillSelected, turnDraftRevisions }: {
  id: string;
  adapter: ListingContactAdapter;
  target: ListingContactTarget | Retained;
  locale: AnonymousAllAILocale;
  stillSelected: () => boolean;
  turnDraftRevisions?: ListingTurnDraftRevisions;
}) {
  const { receipts } = adapter;
  const copy = listingContactResources[locale];
  const headingId = useId();
  const [existingBuyer, setExistingBuyer] = useState(false);
  const [email, setEmail] = useState('');
  const [reservationRejected, setReservationRejected] = useState(false);
  const authLifetime = useRef<AbortController | null>(null);
  useSyncExternalStore(adapter.subscribe, adapter.getVersion, adapter.getVersion);
  const selection = selectionFor(target, turnDraftRevisions);
  const receipt = receipts.read(selection);
  const signedIn = adapter.accountId !== null;
  const text = target.kind === 'draft' ? target.draft.text : target.text;
  const availability = target.kind === 'retained' || !text.trim() ? 'ready' : adapter.readAvailability(target);
  const disabled = availability === 'disabled';
  const turnAssociation = () => selection.kind === 'turn'
    ? receipts.turnAssociation(selection.ordinal, selection.draftRevisions) : undefined;
  const association = turnAssociation();
  const unresolvedOrDelivered = receipt.outcome === 'pending' || receipt.outcome === 'unknown' || receipt.outcome === 'delivered';
  const canAct = association !== 'unresolved' && canStart(availability) && (!signedIn || receipt.canIssue);
  const status = association === 'unresolved' || (reservationRejected && canStart(availability) && !unresolvedOrDelivered)
    ? 'unavailable'
    : receipt.outcome !== 'none' ? receipt.outcome
      : availability === 'pending' ? signedIn ? 'contactPending' : 'authPending'
        : availability !== 'ready' ? availability
          : signedIn && !receipt.canIssue && text.trim() ? 'unavailable' : null;

  // The parent keys this panel by the exact selection. Leaving it disarms
  // unfinished auth and drops the form's transient email and mode.
  useLayoutEffect(() => {
    if (adapter.accountId !== null || disabled) return;
    const lifetime = new AbortController();
    authLifetime.current = lifetime;
    return () => {
      lifetime.abort();
      authLifetime.current = null;
    };
  }, [adapter, disabled]);

  function chooseAuth(choice: ListingContactAuthChoice) {
    const signal = authLifetime.current?.signal;
    if (adapter.accountId !== null || !signal || signal.aborted || target.kind === 'retained'
      || !text.trim() || !stillSelected() || turnAssociation() === 'unresolved') return;
    const { outcome } = receipts.read(selection);
    if ((outcome === 'none' || outcome === 'held' || outcome === 'failed')
      && canStart(adapter.readAvailability(target))) adapter.startAuth(choice, target, signal);
  }

  async function send() {
    if (adapter.accountId === null || target.kind === 'retained' || !text.trim()
      || !stillSelected() || !canStart(adapter.readAvailability(target))) return;
    if (!receipts.read(selection).canIssue) return;
    const attempt = receipts.reserve(selection, adapter.nextCommandId(target), target.kind === 'draft' ? target.draft : undefined);
    setReservationRejected(!attempt);
    if (!attempt) return;
    try {
      await adapter.send(target, attempt);
    } catch {
      receipts.markUnknown(attempt);
    }
  }

  return (
    <section id={id} aria-labelledby={headingId} className="mt-4 rounded-lg border border-gray-200 p-4 text-sm">
      <h4 id={headingId} className="font-semibold text-gray-900">{copy.question}</h4>
      <p className="mt-2 whitespace-pre-wrap break-words text-gray-900">{text.trim() ? text : copy.enterQuestion}</p>
      {status && <p role="status" className="mt-2 text-gray-700">{copy[status]}</p>}
      {target.kind !== 'retained' && text.trim() && !unresolvedOrDelivered && !disabled && (
        <div className="mt-3 space-y-3">
          <p id={`${id}-consent`} className="text-gray-700">{signedIn ? copy.mediation : copy.authConsent}</p>
          {signedIn ? (
            <button type="button" className={actionClass} disabled={!canAct} aria-describedby={`${id}-consent`}
              onClick={() => void send()}>{copy.send}</button>
          ) : (
            <>
              {existingBuyer ? (
                <button type="button" className={actionClass} disabled={!canAct} aria-describedby={`${id}-consent`}
                  onClick={() => chooseAuth({ kind: 'sign-in' })}>{copy.signIn}</button>
              ) : (
                <>
                  <button type="button" disabled={!canAct} aria-describedby={`${id}-consent`}
                    className="rounded-lg border border-gray-300 px-4 py-2.5 font-medium text-gray-900 disabled:opacity-50"
                    onClick={() => chooseAuth({ kind: 'google' })}>{copy.google}</button>
                  <form className="space-y-2" onSubmit={(event) => {
                    event.preventDefault();
                    if (email.trim()) chooseAuth({ kind: 'email-signup', email: email.trim() });
                  }}>
                    <label htmlFor={`${id}-email`} className="block font-medium text-gray-900">{copy.email}</label>
                    <input id={`${id}-email`} type="email" autoComplete="email" required value={email} disabled={!canAct}
                      onChange={(event) => setEmail(event.target.value)} aria-describedby={`${id}-verification`}
                      className="block w-full rounded-lg border border-gray-300 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-[#3F51B5]" />
                    <p id={`${id}-verification`} className="text-gray-700">{copy.verification}</p>
                    <button className={actionClass} disabled={!canAct || !email.trim()} aria-describedby={`${id}-consent`}>
                      {copy.emailSignup}
                    </button>
                  </form>
                </>
              )}
              <button type="button" aria-expanded={existingBuyer} className="block text-[#3F51B5] underline"
                onClick={() => setExistingBuyer(!existingBuyer)}>{existingBuyer ? copy.signUpToggle : copy.signInToggle}</button>
            </>
          )}
        </div>
      )}
    </section>
  );
}
