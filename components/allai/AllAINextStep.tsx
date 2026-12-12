'use client';

import Link from 'next/link';
import { readRequestPrefillTarget } from '@/lib/request-prefill';
import type { AnonymousNextStep } from './AllAIContext';
import { useAllAI } from './AllAIContext';
import { anonymousAllAIResources } from '@/lib/i18n/anonymous-allai';

export default function AllAINextStep({ nextStep }: { nextStep: AnonymousNextStep }) {
  const { locale } = useAllAI();
  const resources = anonymousAllAIResources(locale);
  const requestPrefill = nextStep.action === 'post_request' && readRequestPrefillTarget(nextStep.url);
  const href = nextStep.requires_account && !requestPrefill
    ? `/register?redirect=${encodeURIComponent(nextStep.url)}`
    : nextStep.url;

  const className = "inline-flex min-h-11 items-center rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-300";
  return (
    <div className="mt-3 border-t border-white/10 pt-3" data-testid="allai-next-step">
      {nextStep.requires_account && (
        <p className="mb-2 text-xs text-white/50">{resources.accountRequired}</p>
      )}
      {requestPrefill ? (
        <a href={href} referrerPolicy="no-referrer" className={className}>{nextStep.label}</a>
      ) : (
        <Link href={href} prefetch={href.startsWith('/listings/') ? false : undefined} className={className}>
          {nextStep.label}
        </Link>
      )}
    </div>
  );
}
