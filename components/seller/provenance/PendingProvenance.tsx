import type { ReactNode } from 'react';
import { useAllAILocale } from '@/components/allai/AllAIContext';
import type { Completed } from '@/api/sellerProvenance';
import { matchesProvenanceFields } from '@/lib/provenanceCard';
import schema from '@/public/schemas/provenance-card-confirm.v1.json';
import { problems, toAnswers } from './fields';
import CardDetails from './CardDetails';
import { copy } from './copy';
import { useText } from './Form';

// Pending action binding terms are strings. Keep the original terms and the
// existing page's admission checks even if the action has no structured card.
function readCard(summary: Record<string, unknown>): Completed | undefined {
  if (summary.action !== 'provenance.request_confirm' && summary.action !== 'aim.provenance.request_confirm') return;
  const terms = summary.binding_terms as Record<string, unknown> | undefined;
  const value = terms?.card ?? terms?.provenance_card ?? summary.card ?? summary.provenance_card;
  let card: unknown;
  try {
    card = typeof value === 'string' ? JSON.parse(value) : value;
  } catch {
    return;
  }
  if (!matchesProvenanceFields(schema, card)) return;
  const completed = card as Completed;
  const target = completed.target;
  const validTarget = target.kind === 'workspace_draft' ? target.draft_id :
    target.kind === 'connector_preparation' ? target.preparation_id :
    target.kind === 'listing_version' ? target.listing_id && target.listing_version_id : target.listing_id;
  if (validTarget && !Object.keys(problems(toAnswers(completed))).length) return completed;
}

export default function PendingProvenance({ summary, children }: { summary: Record<string, unknown>; children: ReactNode }) {
  const zh = useAllAILocale() === 'zh-Hans';
  const t = useText(zh);
  const card = readCard(summary);
  if (!card) return children;
  const terms = summary.binding_terms as Record<string, unknown> | undefined;
  const title = [summary.listing_title, terms?.listing_title, summary.title]
    .find((value): value is string => typeof value === 'string' && !!value.trim());
  const onlyCard = terms && (terms.card || terms.provenance_card) &&
    Object.keys(terms).every(key => ['card', 'provenance_card', 'listing_title'].includes(key));
  return <div className="space-y-4">
    <CardDetails card={card} zh={zh} listingTitle={title} />
    <p className="text-sm leading-6">{copy.statement[0]} <span lang="zh-Hans">{copy.statement[1]}</span></p>
    <p className="text-sm font-medium">{copy.binding[0]} <span lang="zh-Hans">{copy.binding[1]}</span></p>
    {onlyCard ? <details>
      <summary className="min-h-11 cursor-pointer text-indigo-700 underline">{t('exactTerms')}</summary>
      {children}
    </details> : children}
  </div>;
}
