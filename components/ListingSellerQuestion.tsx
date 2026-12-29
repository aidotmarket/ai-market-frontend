'use client';

import Link from 'next/link';
import { AxiosError } from 'axios';
import { customerRefusal, INQUIRY_MODERATION_REFUSAL, INQUIRY_REFUSALS } from '@/lib/customerMessages';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { stageListingSellerDraft, type ListingDraftScope } from '@/lib/continuity/listing-seller-draft';
import { validateListingRedirect } from '@/lib/redirect';
import { anonymousAllAIResources } from '@/lib/i18n/anonymous-allai';
import type { OwnedRequest } from '@/api/client';
import { LISTING_DETAILS_ID } from '@/lib/listing-details-anchor';

export type ListingQuestionResources = ReturnType<typeof anonymousAllAIResources>['listingRecovery'];

export function sellerQuestionFailure(error: unknown, copy: ListingQuestionResources) {
  const request = error instanceof AxiosError ? error.config as OwnedRequest | undefined : undefined;
  const status = error instanceof AxiosError ? error.response?.status : undefined;
  if (!status || status === 408 || status >= 500) return { kind: 'unconfirmed' } as const;
  if (status === 409) return { kind: 'conflict' } as const;
  if (status === 401 && request?._authRefreshedWithoutReplay) {
    return { kind: 'retry', message: copy.sellerSendFailed } as const;
  }
  const refusal = customerRefusal(error, INQUIRY_REFUSALS, '');
  return { kind: 'failed', message: refusal === INQUIRY_MODERATION_REFUSAL ? copy.sellerModeration : refusal } as const;
}

export function sellerQuestionLengthIssue(question: string) {
  const length = Array.from(question).length;
  return length < 10 ? 'sellerTooShort' : length > 5000 ? 'sellerOverLimit' : undefined;
}

export function SellerQuestionChoice({ scope, question, independentQuestion, copy, onCancel, current, onAuthNavigation,
  authUnavailable, prepareReturn, navigateReturn, notice, surface = 'widget' }: {
  scope: ListingDraftScope;
  /** Shown only while the sign-in choice it refers to is actually offered. */
  notice?: string;
  surface?: 'widget' | 'panel';
  question: string;
  independentQuestion?: string;
  copy: ListingQuestionResources;
  onCancel: () => void;
  current: () => boolean;
  authUnavailable?: boolean;
  prepareReturn?: (entry: 'login' | 'register') => boolean;
  navigateReturn?: (entry: 'login' | 'register') => boolean;
  onAuthNavigation?: () => void;
}) {
  const titleId = useId();
  const requestsDescriptionId = useId();
  const heading = useRef<HTMLParagraphElement>(null);
  const opener = useRef<HTMLElement>(null);
  const [unavailableQuestion, setUnavailableQuestion] = useState<string>();
  useLayoutEffect(() => {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && !heading.current?.parentElement?.contains(focused)) opener.current = focused;
    heading.current?.focus();
  }, [question]);
  const canNavigate = !authUnavailable && Boolean(validateListingRedirect(scope.destination));
  const redirect = encodeURIComponent(scope.destination);
  return (
    <div role="group" aria-labelledby={titleId} className="mt-2 rounded-lg border border-gray-200 p-3 text-sm text-gray-800 bg-white">
      <p id={titleId} ref={heading} tabIndex={-1} className="font-medium">{copy.sellerDraft}</p>
      <p className="my-1 whitespace-pre-wrap break-words">{question}</p>
      {notice && canNavigate && unavailableQuestion !== question && <p role="status" className="my-1">{notice}</p>}
      <p>{canNavigate && unavailableQuestion !== question ? copy.sellerAuth : copy.sellerAuthUnavailable}</p>
      <div className="flex flex-wrap gap-x-4 text-[#3F51B5]">
        {canNavigate && (['register', 'login'] as const).map(entry => navigateReturn ? (
          <button key={entry} type="button" className="inline-flex min-h-11 items-center underline" onClick={() => {
            if (current() && !sellerQuestionLengthIssue(question) && !navigateReturn(entry)) setUnavailableQuestion(question);
          }}>
            {entry === 'register' ? copy.sellerSignUp : copy.sellerSignIn}
          </button>
        ) : (
          <Link key={entry} href={`/${entry}?redirect=${redirect}`} prefetch={false}
            data-allai-guarded-nav="true"
            onNavigate={event => {
              if (!current() || sellerQuestionLengthIssue(question)
                || !(prepareReturn ? prepareReturn(entry)
                  : stageListingSellerDraft(scope, question, entry, independentQuestion, surface))) {
                event.preventDefault();
                return;
              }
              onAuthNavigation?.();
            }}
            className="inline-flex min-h-11 items-center underline">
            {entry === 'register' ? copy.sellerSignUp : copy.sellerSignIn}
          </Link>
        ))}
        <a href="/requests" target="_blank" rel="noopener noreferrer" aria-describedby={requestsDescriptionId}
          className="inline-flex min-h-11 items-center underline">
          {copy.browseDataRequests}
        </a>
        <button type="button" onClick={() => {
          opener.current?.focus();
          onCancel();
        }} className="min-h-11 underline">{copy.cancel}</button>
      </div>
      <p id={requestsDescriptionId} className="text-gray-600">{copy.dataRequestsAccess}</p>
    </div>
  );
}

export function SellerQuestionButton({ copy, signedIn, disabled, onClick, dark = false, expanded }: {
  copy: ListingQuestionResources;
  signedIn: boolean;
  dark?: boolean;
  expanded?: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return <button type="button" disabled={disabled} onClick={onClick} aria-expanded={expanded}
    className={`mt-2 min-h-11 rounded-lg border px-3 text-sm font-medium disabled:opacity-50 ${dark
      ? 'border-blue-300 text-blue-200 hover:bg-white/10' : 'border-[#3F51B5] text-[#3F51B5] hover:bg-indigo-50'}`}>
    {signedIn ? copy.sendSeller : copy.askSeller}
  </button>;
}

export type ListingInformationLinks = {
  schemaHref?: '#listing-schema' | '#listing-key-fields';
  documentationHref?: '#technical-documentation' | '#listing-documentation';
  sampleHref?: '#listing-sample-files' | '#listing-sample-preview';
};

/** A link to the listing's public details that works in every listing configuration. */
export function ListingDetailsLink({ copy }: { copy: ListingQuestionResources }) {
  return <a href={`#${LISTING_DETAILS_ID}`} className="inline-flex min-h-11 items-center underline" onClick={() => {
    // The fragment navigation scrolls (honouring scroll-margin); move keyboard focus to the same place.
    document.getElementById(LISTING_DETAILS_ID)?.focus({ preventScroll: true });
  }}>{copy.publicListingDetails}</a>;
}

export function PublicListingLinks({ copy, schemaHref, documentationHref, sampleHref }: ListingInformationLinks & {
  copy: ListingQuestionResources;
}) {
  if (!schemaHref && !documentationHref && !sampleHref) return null;
  return <span className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
    {schemaHref && <a href={schemaHref} className="underline">{copy.schema}</a>}
    {documentationHref && <a href={documentationHref} className="underline">{copy.documentation}</a>}
    {sampleHref && <a href={sampleHref} className={sampleHref === '#listing-sample-preview'
      ? 'hidden underline group-has-[#listing-sample-preview]/listing:inline' : 'underline'}>{copy.sample}</a>}
  </span>;
}
