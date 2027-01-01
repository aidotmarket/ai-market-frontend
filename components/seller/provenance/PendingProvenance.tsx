import type { ReactNode } from 'react';
import { useAllAILocale } from '@/components/allai/AllAIContext';
import { targetId, type Completed } from '@/api/sellerProvenance';
import { matchesProvenanceFields } from '@/lib/provenanceCard';
import schema from '@/public/schemas/provenance-card-confirm.v1.json';
import { problems, toAnswers } from './fields';
import CardDetails from './CardDetails';
import { copy } from './copy';
import { useText } from './Form';

export function readPendingProvenance(summary: Record<string, unknown>): Completed | null | undefined {
  if (summary.action !== 'provenance.request_confirm' && summary.action !== 'aim.provenance.request_confirm') return;
  const terms = summary.binding_terms as Record<string, unknown> | undefined;
  const value = terms?.card;
  let card: unknown;
  try {
    card = typeof value === 'string' ? JSON.parse(value) : value;
  } catch {
    return null;
  }
  if (!matchesProvenanceFields(schema, card)) return null;
  const completed = card as Completed & { expected_card_sha256?: string };
  const target = completed.target;
  const id = targetId(target);
  const ids = Object.entries(target).filter(([key, value]) => key !== 'kind' && value != null);
  if (!id || ids.length !== 1 ||
      (terms?.target_kind !== undefined && terms.target_kind !== target.kind) ||
      (terms?.target_id !== undefined && terms.target_id !== id)) return null;

  // The server also hashes the live content binding. Compare the hashes available to this review.
  const hash = terms?.completed_card_sha256;
  if (hash !== undefined && (!matchesProvenanceFields(schema.properties.expected_card_sha256, hash) ||
      (completed.expected_card_sha256 !== undefined && hash !== completed.expected_card_sha256))) return null;
  return Object.keys(problems(toAnswers(completed))).length ? null : completed;
}

export default function PendingProvenance({ summary, card, children }: { summary: Record<string, unknown>; card: Completed | null | undefined; children: ReactNode }) {
  const zh = useAllAILocale() === 'zh-Hans';
  const t = useText(zh);
  if (card === null) return <p role="alert">{t('pendingUnavailable')}</p>;
  if (!card) return children;
  const terms = summary.binding_terms as Record<string, unknown> | undefined;
  const title = [summary.listing_title, terms?.listing_title, summary.title]
    .find((value): value is string => typeof value === 'string' && !!value.trim());
  return <div className="space-y-4">
    <CardDetails card={card} zh={zh} listingTitle={title} />
    <p className="text-sm leading-6">{copy.statement[0]} <span lang="zh-Hans">{copy.statement[1]}</span></p>
    <p className="text-sm font-medium">{copy.binding[0]} <span lang="zh-Hans">{copy.binding[1]}</span></p>
    <details>
      <summary className="min-h-11 cursor-pointer text-indigo-700 underline">{t('exactTerms')}</summary>
      {children}
    </details>
  </div>;
}
