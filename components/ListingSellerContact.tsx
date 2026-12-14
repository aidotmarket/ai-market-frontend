'use client';

import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ListingContactAdapter, ListingContactAuthChoice, ListingContactTarget } from '@/lib/continuity/listing-contact';
import type { AnonymousAllAILocale } from '@/lib/i18n/anonymous-allai';
import { listingContactResources } from '@/lib/i18n/listing-contact';

const actionClass = 'rounded-lg bg-[#3F51B5] px-4 py-2.5 text-sm font-medium text-white disabled:opacity-50';

export default function ListingSellerContact({ id, adapter, target, locale, readOnly, stillSelected }: {
  id: string;
  adapter: ListingContactAdapter;
  target: ListingContactTarget;
  locale: AnonymousAllAILocale;
  readOnly: boolean;
  stillSelected: () => boolean;
}) {
  const { receipts } = adapter;
  const copy = listingContactResources[locale];
  const headingId = useId();
  const [existingBuyer, setExistingBuyer] = useState(false);
  const [email, setEmail] = useState('');
  const authLifetime = useRef<AbortController | null>(null);
  useSyncExternalStore(receipts.subscribe, receipts.getVersion, receipts.getVersion);
  useSyncExternalStore(adapter.subscribe, adapter.getVersion, adapter.getVersion);
  const availability = adapter.readAvailability(target);
  const identity = { kind: 'draft', question: target.question } as const;
  const receipt = receipts.read(identity);
  const signedIn = adapter.accountId !== null;
  const disabled = availability === 'disabled';
  const { id: questionId, draftRevision } = target.question;

  useLayoutEffect(() => {
    if (readOnly || signedIn || disabled) return;
    const lifetime = new AbortController();
    authLifetime.current = lifetime;
    return () => {
      lifetime.abort();
      authLifetime.current = null;
    };
  }, [adapter, disabled, readOnly, signedIn, questionId, draftRevision, target.text]);

  const settledOrUncertain = receipt.outcome === 'delivered' || receipt.outcome === 'pending' || receipt.outcome === 'unknown';
  const status = receipt.outcome !== 'none' ? receipt.outcome
    : availability === 'pending' ? 'authPending'
      : availability !== 'ready' ? availability
      : signedIn && !receipt.canIssue ? 'unavailable' : null;
  const canAct = (availability === 'ready' || availability === 'interrupted') && (!signedIn || receipt.canIssue);

  function canUseSelection() {
    return !readOnly && stillSelected() && (target.selection.kind !== 'turn' || receipts.promote(target.question, target.selection.ordinal));
  }

  function chooseAuth(choice: ListingContactAuthChoice) {
    const signal = authLifetime.current?.signal;
    if (adapter.accountId !== null || !signal || signal.aborted) return;
    const current = adapter.readAvailability(target);
    const { outcome } = receipts.read(identity);
    if ((current === 'ready' || current === 'interrupted')
      && (outcome === 'none' || outcome === 'held' || outcome === 'failed')
      && canUseSelection()) adapter.startAuth(choice, target, signal);
  }

  async function send() {
    if (adapter.accountId === null) return;
    const availability = adapter.readAvailability(target);
    if ((availability !== 'ready' && availability !== 'interrupted')
      || !receipts.read(identity).canIssue || !canUseSelection()) return;
    const attempt = receipts.reserve(target.selection, adapter.nextCommandId(target));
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
      {target.text.trim() ? (
        <p className="mt-2 whitespace-pre-wrap break-words text-gray-900">{target.text}</p>
      ) : <p className="mt-2 text-gray-700">{copy.enterQuestion}</p>}
      {status && <p role="status" className="mt-2 text-gray-700">{copy[status]}</p>}
      {!readOnly && target.text.trim() && !settledOrUncertain && !disabled && (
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
