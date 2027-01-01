import type { ReactNode } from 'react';
import { safetyKeys, targetId, type Completed, type Preview, type SellerState } from '@/api/sellerProvenance';
import { readProvenanceCard } from '@/lib/provenanceCard';
import { useText } from './Form';
import { optionLabel, toAnswers, type Field } from './fields';
import { copy, type TextKey } from './copy';

type Row = [TextKey, ReactNode];

function Rows({ title, rows, zh }: { title: TextKey; rows: Row[]; zh: boolean }) {
  const t = useText(zh);
  return <section className="space-y-2">
    <h4 className="font-semibold text-gray-900">{t(title)}</h4>
    <dl className="divide-y divide-gray-100 border-t border-gray-200">
      {rows.map(([key, value]) => <div key={key} className="grid gap-1 py-2 sm:grid-cols-2 sm:gap-4">
        <dt className="text-gray-600">{t(key)}</dt>
        <dd className="min-w-0 font-medium whitespace-pre-wrap wrap-anywhere" dir="auto">{value || t('unspecified')}</dd>
      </div>)}
    </dl>
  </section>;
}

export default function CardDetails({ card, zh, preview, state }: {
  card: Completed; zh: boolean; preview?: Preview; state?: SellerState;
}) {
  const t = useText(zh);
  const projected = readProvenanceCard({ provenance_card: preview?.public_card });
  const answers = toAnswers(card);
  const selected = (key: Field): Row => [key, t(optionLabel(key, answers[key] ?? 'unspecified'))];
  const yesNo = (value: boolean | null) => t(value === null ? 'unspecified' : value ? 'yes' : 'no');
  const rights = projected?.model_weight_and_commercial_rights ?? state?.model_weight_and_commercial_rights;
  const facts = projected?.platform_checked_facts ?? state?.platform_checked_facts;
  const notes = projected ? projected.seller_declaration.seller_notes : card.seller_notes;
  const share = card.source_and_creation.synthetic_share_pct;
  return <div className="space-y-5 text-sm leading-6">
    <Rows title="target" zh={zh} rows={[[card.target.kind, targetId(card.target)],
      ...(card.target.kind === 'listing_version' ? [['legacy_listing', card.target.listing_id] as Row] : [])]} />
    <section className="space-y-4 rounded-xl border border-indigo-200 p-3 sm:p-5">
      <h3 className="text-lg font-semibold text-indigo-950">{t('publicView')}</h3>
      <Rows title="source" zh={zh} rows={[
        selected('origin_kind'), selected('human_synthetic_split'),
        ['previewShare', share == null ? null : <>{100 - share}% {t('human')}, {share}% {t('synthetic')}</>],
        selected('frontier_model_mixing'), ['frontier_model_families', answers.frontier_model_families],
      ]} />
      <Rows title="privacy" zh={zh} rows={[selected('privacy_consent_status'),
        ['screening', t(projected?.privacy_and_consent.cross_border_eligibility ?? 'notEvaluated')]]} />
      {projected && <p>{projected.privacy_and_consent.eligibility_disclaimer}</p>}
      <Rows title="freshness" zh={zh} rows={[
        ['collection_window_start', answers.collection_window_start], ['collection_window_end', answers.collection_window_end],
        ['edition', projected?.freshness_and_exposure.edition_model],
        selected('refresh_cadence'), selected('public_web_exposure'), selected('contamination_attestation'),
        ['benchmark_exclusions', answers.benchmark_exclusions],
      ]} />
      <Rows title="declaration" zh={zh} rows={[selected('rights_attestation_status'), ['seller_notes', notes]]} />
      <div className="space-y-4 rounded-lg bg-indigo-50 p-3">
        <h4 className="font-semibold">{t('platform')}</h4>
        <p>{t('after')}</p>
        {rights && <Rows title="licence" zh={zh} rows={[
          ['aiRights', t(Object.hasOwn(copy, rights.ai_rights_scope) ? rights.ai_rights_scope as TextKey : 'unspecified')],
          ['commercial', yesNo(rights.commercial_training_allowed)], ['weights', yesNo(rights.permanent_model_weights_retained)],
          ['licenceCode', rights.license_code], ['licenceVersion', rights.license_version], ['licenceHash', rights.license_sha256],
        ]} />}
        {facts && <><Rows title="checks" zh={zh} rows={[
          ['hashes', facts.file_hashes.join('\n')], ['scan', t(facts.schema_row_scan_status === 'verified' ? 'verified' : 'notRun')],
          ['domain', facts.verified_org_domain], ['signature', yesNo(facts.license_signature_verified)],
          ['region', yesNo(facts.storage_region_proven)],
        ]} /><p className="wrap-anywhere">{facts.disclaimer}</p></>}
      </div>
    </section>
    <section className="space-y-3 rounded-xl border border-gray-200 bg-gray-50 p-3 sm:p-5">
      <h3 className="text-lg font-semibold">{t('privateView')}</h3>
      <Rows title="safety" zh={zh} rows={[
        ...safetyKeys.map(selected), ['entity_jurisdiction', answers.entity_jurisdiction],
        selected('export_attestation'), ['rights_evidence_ref', card.rights_evidence_ref],
      ]} />
    </section>
  </div>;
}
