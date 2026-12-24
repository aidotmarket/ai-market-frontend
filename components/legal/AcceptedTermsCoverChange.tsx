'use client';

import { useEffect, useState } from 'react';
import { getTermsAcceptanceStatus, type TermsPartyContext } from '@/api/legal';
import { useAllAILocale } from '@/components/allai/AllAIContext';
import { getTermsPartyContext, isPurposeTermsStatus } from '@/components/legal/termsContext';
import type { AnonymousAllAILocale } from '@/lib/i18n/anonymous-allai';
import { useAuthStore } from '@/store/auth';
import type { User } from '@/types';

export const ACCEPTED_TERMS_COVER_CHANGE_COPY = {
  en: { before: 'The ', terms: 'Terms', after: ' you accepted also cover this change.' },
  es: { before: 'Los ', terms: 'Términos', after: ' que aceptaste también cubren este cambio.' },
  'zh-Hans': { before: '你已接受的', terms: '条款', after: '也适用于此更改。' },
} satisfies Record<AnonymousAllAILocale, { before: string; terms: string; after: string }>;

// A server that knows `purpose` answers the publication rule in the first call, whatever scope is sent.
// An older server answers per scope, so then an acceptance in either scope counts, as before:
// the seller's own, or their organization's when they have one.
function acceptanceContexts(user: User | null | undefined): TermsPartyContext[] {
  const context = getTermsPartyContext(user);
  if (!context) return [];
  const individual: TermsPartyContext = { scope: 'individual', party_id: context.party_id };
  return context.scope === 'organization' ? [individual, context] : [individual];
}

async function sellerTermsAccepted(contexts: TermsPartyContext[]): Promise<boolean> {
  for (const context of contexts) {
    try {
      const status = await getTermsAcceptanceStatus(context, 'seller_publication');
      if (status.accepted || isPurposeTermsStatus(status)) return status.accepted;
    } catch { /* An older server may still confirm the other scope. */ }
  }
  return false;
}

/**
 * A plain line for saving or publishing a change to a listing that has been published before.
 * It is shown only once a recorded Terms acceptance is confirmed; no acceptance or a failed check shows nothing.
 * Render it only for such changes: a first publication keeps its own Terms step.
 */
export default function AcceptedTermsCoverChange({ className = 'text-xs text-gray-500' }: { className?: string }) {
  const user = useAuthStore((state) => state.user);
  const copy = ACCEPTED_TERMS_COVER_CHANGE_COPY[useAllAILocale()];
  const contexts = acceptanceContexts(user);
  const contextKey = contexts.length ? JSON.stringify(contexts) : null;
  const [acceptedKey, setAcceptedKey] = useState<string | null>(null);

  useEffect(() => {
    if (!contextKey) return;
    let active = true;
    void sellerTermsAccepted(JSON.parse(contextKey) as TermsPartyContext[]).then((accepted) => {
      if (active && accepted) setAcceptedKey(contextKey);
    });
    return () => { active = false; };
  }, [contextKey]);

  if (!contextKey || acceptedKey !== contextKey) return null;
  return (
    <p className={className}>
      {copy.before}
      <a href="/legal/terms" target="_blank" rel="noopener noreferrer" className="underline">{copy.terms}</a>
      {copy.after}
    </p>
  );
}
