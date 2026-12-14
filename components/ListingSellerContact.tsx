'use client';

import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { ListingSellerContactMethod, ListingSellerContactOutcome } from '@/lib/continuity/listing';
import type { AnonymousAllAILocale } from '@/lib/i18n/anonymous-allai';
import { listingSellerContactCopy } from '@/lib/i18n/listing-seller-contact';

const button = 'w-full rounded-lg border border-gray-300 px-4 py-2.5 text-sm font-medium disabled:opacity-50';

export default function ListingSellerContact({
  locale, question, signedIn, focusOnOpen, availability, outcome, locked, onSend,
}: {
  locale: AnonymousAllAILocale;
  question: string;
  signedIn: boolean;
  focusOnOpen: boolean;
  availability: 'ready' | 'unavailable' | 'disabled';
  outcome?: ListingSellerContactOutcome;
  locked: boolean;
  onSend: (method: ListingSellerContactMethod) => void;
}) {
  const copy = listingSellerContactCopy[locale];
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [mode, setMode] = useState<'signup' | 'signin'>('signup');
  const disabled = locked || !question.trim();

  useLayoutEffect(() => {
    if (focusOnOpen) heading.current?.focus();
  }, [focusOnOpen]);

  const status = availability === 'disabled' ? copy.disabled
    : availability === 'unavailable' ? copy.status.unavailable
      : outcome ? copy.status[outcome] : undefined;

  return (
    <section aria-labelledby={id} className="mt-4 space-y-3 rounded-lg border border-gray-200 p-4 text-sm">
      <h4 id={id} ref={heading} tabIndex={-1} className="font-semibold text-gray-900">{copy.contact}</h4>
      {question.trim() ? (
        <blockquote aria-label={copy.question} className="whitespace-pre-wrap break-words border-l-2 border-gray-200 pl-3">
          {question}
        </blockquote>
      ) : <p>{copy.enterQuestion}</p>}
      <p role="status">{status}</p>
      {availability === 'ready' && outcome !== 'delivered' && (
        signedIn ? (
          <>
            <p>{copy.mediation}</p>
            <button type="button" className={button} disabled={disabled}
              onClick={() => onSend({ kind: 'signed-in' })}>
              {copy.send}
            </button>
          </>
        ) : (
          <>
            <p id={`${id}-consent`}>{copy.authConsent}</p>
            <button type="button" className={button} disabled={disabled} aria-describedby={`${id}-consent`}
              onClick={() => onSend({ kind: 'google', mode })}>
              {copy.google}
            </button>
            <form className="space-y-2" onSubmit={(event) => {
              event.preventDefault();
              const email = new FormData(event.currentTarget).get('email');
              if (!disabled && typeof email === 'string' && email.trim()) onSend({ kind: 'email', mode, email: email.trim() });
            }}>
              <label htmlFor={`${id}-email`} className="block font-medium">{copy.email}</label>
              <input id={`${id}-email`} name="email" type="email" required autoComplete="email" disabled={disabled}
                aria-describedby={`${id}-verification`}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 focus:ring-2 focus:ring-[#3F51B5]"
              />
              <p id={`${id}-verification`}>{copy.verification}</p>
              <button type="submit" className={button} disabled={disabled} aria-describedby={`${id}-consent ${id}-verification`}>
                {mode === 'signup' ? copy.emailSignup : copy.emailSignIn}
              </button>
            </form>
            <button type="button" disabled={locked} className="text-[#3F51B5] underline disabled:opacity-50"
              onClick={() => setMode(mode === 'signup' ? 'signin' : 'signup')}>
              {mode === 'signup' ? copy.signIn : copy.createAccount}
            </button>
          </>
        )
      )}
    </section>
  );
}
