'use client';

import { useId, useLayoutEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { getPrivateInquiryHistory, type PrivateInquiryHistory } from '@/api/inquiry-private-history';
import { useAllAILocale } from '@/components/allai/AllAIContext';
import { authSessionOwner, subscribeAuthSessionOwner } from '@/lib/auth-session-owner';
import { inquiryPrivateHistoryCopy } from '@/lib/i18n/inquiry-private-history';
import { useAuthStore } from '@/store/auth';

interface Props {
  id: string;
  buyerId: string;
  detailOwner: number;
  isCurrent: () => boolean;
}

export default function BuyerPrivateInquiryHistory({ id, buyerId, detailOwner, isCurrent }: Props) {
  const [history, setHistory] = useState<PrivateInquiryHistory | null>(null);
  const heading = useId();
  const locale = useAllAILocale();
  const copy = inquiryPrivateHistoryCopy[locale];

  useLayoutEffect(() => {
    const pathname = window.location.pathname;
    let active = true;
    let retired = detailOwner !== authSessionOwner();
    let pageHidden = false;
    let read: AbortController | undefined;

    const currentToken = () => {
      const { user, token, isAuthenticated } = useAuthStore.getState();
      return active && !retired && isCurrent() && window.location.pathname === pathname
        && !pageHidden && !document.hidden && isAuthenticated && user?.id === buyerId
        ? token : null;
    };
    const clear = () => {
      read?.abort();
      read = undefined;
      setHistory(null);
    };
    const refresh = async () => {
      clear();
      const token = currentToken();
      if (!token) return;
      const generation = authSessionOwner();
      const request = new AbortController();
      read = request;
      const data = await getPrivateInquiryHistory(id, request.signal);
      if (read === request && currentToken() === token && authSessionOwner() === generation) setHistory(data);
    };
    const unsubscribeOwner = subscribeAuthSessionOwner((change) => {
      if (change === 'session') retired = true;
      clear();
    });
    const unsubscribeAuth = useAuthStore.subscribe((state, previous) => {
      if (state.token !== previous.token || state.isAuthenticated !== previous.isAuthenticated
        || state.user?.id !== previous.user?.id) {
        void refresh();
      }
    });
    const onPageHide = () => {
      pageHidden = true;
      // Remove plaintext before a back/forward cache snapshot can be taken.
      flushSync(clear);
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      pageHidden = false;
      // Let the existing session owner signal retire the pre-restore read first.
      queueMicrotask(() => { if (active) void refresh(); });
    };
    const onVisibilityChange = () => { void refresh(); };
    const onPopState = () => { if (window.location.pathname !== pathname) clear(); };

    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('popstate', onPopState);
    document.addEventListener('visibilitychange', onVisibilityChange);
    void refresh();
    return () => {
      active = false;
      read?.abort();
      unsubscribeOwner();
      unsubscribeAuth();
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('popstate', onPopState);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [id, buyerId, detailOwner, isCurrent]);

  if (!history?.length) return null;
  return (
    <section aria-labelledby={heading} lang={locale} className="mb-6 rounded-xl border border-gray-200 p-6">
      <h2 id={heading} className="text-lg font-semibold text-gray-900">{copy.heading}</h2>
      <p className="mt-1 text-sm text-gray-600">{copy.description}</p>
      <ol className="mt-4 list-decimal space-y-4 pl-6">
        {history.flatMap(({ turns }) => turns).map((turn, index) => (
          <li key={index} className="pl-1">
            <p className="text-sm font-semibold text-gray-900">{copy.question}</p>
            <p dir="auto" className="whitespace-pre-wrap break-words">{turn.question}</p>
            {turn.outcome === 'answer' ? (
              <>
                <p className="mt-2 text-sm font-semibold text-gray-900">{copy.answer}</p>
                <p dir="auto" className="whitespace-pre-wrap break-words">{turn.answer}</p>
              </>
            ) : <p className="mt-2 text-sm text-gray-600">{copy.outcomes[turn.outcome]}</p>}
          </li>
        ))}
      </ol>
    </section>
  );
}
