'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { createInquiry } from '@/api/conversations';
import { takeListingSellerDraft } from '@/lib/continuity/listing-seller-draft';
import { SellerQuestionButton, SellerQuestionChoice, sellerQuestionFailure, sellerQuestionLengthIssue, type ListingQuestionResources } from '@/components/ListingSellerQuestion';
import type { ListingChatVisit, Message } from './AllAIContext';

type Delivery =
  | { kind: 'sending' | 'conflict' | 'unconfirmed' | 'retry' }
  | { kind: 'failed'; message: string }
  | { kind: 'sent'; id: string };

export function usePanelSellerQuestion(
  visit: ListingChatVisit | null | undefined, messages: Message[], streaming: boolean,
  copy: ListingQuestionResources, open: () => void, close: () => void,
) {
  const request = useRef<AbortController | null>(null);
  const attempted = useRef(new Set<string>());
  const [deliveries, setDeliveries] = useState<Record<string, Delivery>>({});
  const [selected, setSelected] = useState<string>();
  const [restored, setRestored] = useState<{ visit: ListingChatVisit; question: string }>();
  const returned = restored?.visit === visit ? restored?.question : undefined;

  useLayoutEffect(() => {
    attempted.current.clear();
    setDeliveries({});
    setSelected(undefined);
    setRestored(previous => previous?.visit === visit ? previous : undefined);
    if (visit?.current()) {
      const draft = takeListingSellerDraft(visit.scope, 'panel');
      if (visit.signedIn && draft?.question !== undefined) {
        setRestored({ visit, question: draft.question });
        open();
      }
    }
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [open, visit]);

  const blocked = Object.values(deliveries).some(result => result.kind !== 'failed' && result.kind !== 'retry');

  function questionFor(turn: string) {
    return turn === 'returned' ? returned
      : messages.find(message => message.id === turn && message.role === 'assistant' && !message.historical)?.sellerQuestion;
  }

  async function send(turn: string, question: string) {
    if (!visit?.current() || !visit.signedIn || request.current || attempted.current.has(turn)
      || questionFor(turn) !== question || sellerQuestionLengthIssue(question)) return;
    const controller = new AbortController();
    request.current = controller;
    attempted.current.add(turn);

    function record(result: Delivery) {
      if (visit?.current() && request.current === controller) {
        setDeliveries(previous => ({ ...previous, [turn]: result }));
      }
    }

    record({ kind: 'sending' });
    try {
      const inquiry = await createInquiry(visit.scope.listingId, question, true, controller.signal);
      record({ kind: 'sent', id: inquiry.id });
    } catch (error) {
      const failure = sellerQuestionFailure(error);
      record(failure);
      if (visit.current() && request.current === controller) {
        if (failure.kind === 'retry') attempted.current.delete(turn);
        if (failure.kind === 'retry' || failure.kind === 'failed') request.current = null;
      }
    }
  }

  function renderQuestion(turn: string, question: string) {
    if (!visit?.current()) return null;
    const lengthIssue = sellerQuestionLengthIssue(question);
    if (lengthIssue && turn !== 'returned') return <p className="mt-2">{copy[lengthIssue]}</p>;
    const result = deliveries[turn];
    const signedIn = visit.signedIn;
    return (
      <div className="mt-2 border-t border-white/15 pt-2">
        {(signedIn || turn === 'returned') && <>
          <p className="font-medium">{copy.sellerDraft}</p>
          <p className="whitespace-pre-wrap break-words">{question}</p>
        </>}
        {lengthIssue ? <p>{copy[lengthIssue]}</p> : <SellerQuestionButton dark copy={copy} signedIn={signedIn}
          disabled={streaming || blocked || Boolean(result && result.kind !== 'retry')}
          expanded={signedIn ? undefined : selected === turn}
          onClick={() => {
            if (!visit.current() || streaming || questionFor(turn) !== question) return;
            if (signedIn) void send(turn, question);
            else setSelected(turn);
          }} />}
        {turn === 'returned' && !blocked && (
          <button type="button" className="ml-3 min-h-11 underline" onClick={() => {
            setRestored(undefined);
            setSelected(undefined);
          }}>{copy.cancel}</button>
        )}
        {selected === turn && !signedIn && (
          <SellerQuestionChoice scope={visit.scope} surface="panel" question={question} copy={copy}
            current={() => visit.current() && !streaming && questionFor(turn) === question}
            onCancel={() => setSelected(undefined)} onAuthNavigation={close} />
        )}
        {result?.kind === 'retry' && <p role="alert">{copy.sellerSendFailed}</p>}
        {result?.kind === 'failed' && <p role="alert">{result.message || copy.sellerNotSent}</p>}
        {result?.kind === 'conflict' && <p role="alert">{copy.sellerAlreadyExists}{' '}
          <Link href="/dashboard/inquiries" className="underline">{copy.viewInquiries}</Link>
        </p>}
        {result?.kind === 'unconfirmed' && <p role="status">{copy.sellerUnconfirmed}{' '}
          <Link href="/dashboard/inquiries" className="underline">{copy.viewInquiries}</Link>
        </p>}
        {result?.kind === 'sent' && <p role="status">{copy.sellerSent}{' '}
          <Link href={`/dashboard/inquiries/${encodeURIComponent(result.id)}`} className="underline">{copy.viewInquiry}</Link>
        </p>}
      </div>
    );
  }

  return {
    forMessage: (message: Message) => !message.historical && message.sellerQuestion !== undefined
      ? renderQuestion(message.id, message.sellerQuestion) : null,
    returnedDraft: returned !== undefined ? renderQuestion('returned', returned) : null,
  };
}
